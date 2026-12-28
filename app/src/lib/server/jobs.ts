// In-process job runner (DESIGN §13, §19). One replica (ADR-001), so no leader election. Started after migrations,
// stopped before the DB closes. Claim due reminders in a txn, send outside it, record the result. One row = one send.
import * as webpush from 'web-push';
import { createHash } from 'node:crypto';
import { handle } from './db';
import { env } from './env';
import { newId } from './crypto';
import { advanceRepeating, sourceInfo, type Source } from './reminders';
import { offsetMs, type Unit } from '$lib/remind';
import { digestDue, digestKey, digestText, purgeDigest } from './digest';
import * as usersRepo from './repo/users';
import * as meta from './repo/meta';
import { isoPlus, nowUtcIso } from '$lib/time';

const db = () => handle().sqlite;
const LATE_MS = 60 * 60_000; // D-14: more than an hour late = "missed", shown once, marked late
const STUCK_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;

export const pushEnabled = () => !!env().VAPID_PUBLIC_KEY && !!env().VAPID_PRIVATE_KEY;

// ---------- subscriptions ----------
export const MAX_DEVICES = 10;
const SEND_TIMEOUT_MS = 10_000;
// Browsers' push services. Anything else = the server would POST to a URL a member chose (SSRF).
const PUSH_HOSTS = [
	'fcm.googleapis.com',
	'push.services.mozilla.com',
	'notify.windows.com',
	'push.apple.com',
];
export function pushHostOk(endpoint: string): boolean {
	try {
		const u = new URL(endpoint);
		const h = u.hostname.toLowerCase();
		return (
			u.protocol === 'https:' &&
			(u.port === '' || u.port === '443') &&
			!u.username &&
			!u.password &&
			PUSH_HOSTS.some((p) => h === p || h.endsWith('.' + p))
		);
	} catch {
		return false;
	}
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
/** 'taken' = another account holds this endpoint with other keys; 'full' = MAX_DEVICES reached */
export function subscribe(
	userId: string,
	sub: { endpoint: string; keys: { p256dh: string; auth: string } },
	ua: string | null,
): 'ok' | 'taken' | 'full' {
	const h = hash(sub.endpoint);
	return db().transaction(() => {
		// same device re-subscribes, or the same browser switches account (same auth secret)
		const old = db().prepare(`SELECT user_id, auth FROM push_subscriptions WHERE endpoint_hash = ?`).get(h) as { user_id: string; auth: string } | undefined; // prettier-ignore
		if (old && old.user_id !== userId && old.auth !== sub.keys.auth) return 'taken' as const;
		if (old) db().prepare(`DELETE FROM push_subscriptions WHERE endpoint_hash = ?`).run(h);
		else if (subscriptionCount(userId) >= MAX_DEVICES) return 'full' as const;
		db().prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint_hash, endpoint, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
			.run(newId('psub'), userId, h, sub.endpoint, sub.keys.p256dh, sub.keys.auth, ua?.slice(0, 300) ?? null, nowUtcIso()); // prettier-ignore
		return 'ok' as const;
	})();
}
/** turning push off deletes our row at once: the push service may keep accepting for a while (ADR-006) */
export function unsubscribe(userId: string, endpoint: string): boolean {
	return (
		db()
			.prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint_hash = ?`)
			.run(userId, hash(endpoint)).changes > 0
	);
}
export const subscriptionCount = (userId: string) =>
	(
		db()
			.prepare(`SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL`)
			.get(userId) as { n: number }
	).n;

/** send to every live device of a user. Payload = title + route only (no private body, DESIGN §13). */
export async function pushTo(
	userId: string,
	payload: {
		title: string;
		body?: string;
		route: string;
		reminderId?: string;
		sourceType?: string;
		sourceId?: string;
	},
): Promise<{ sent: number; failed: number; error?: string }> {
	if (!pushEnabled()) return { sent: 0, failed: 0 };
	const e = env();
	const subs = db().prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL`).all(userId) as { id: string; endpoint: string; p256dh: string; auth: string }[]; // prettier-ignore
	const liveSubs: typeof subs = [];
	for (const s of subs) {
		if (!pushHostOk(s.endpoint)) {
			// rows saved before the host allowlist: never send, drop them
			db().prepare(`UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?`).run(nowUtcIso(), s.id);
			continue;
		}
		liveSubs.push(s);
	}
	const body = JSON.stringify(payload);
	const options = {
		vapidDetails: { subject: e.VAPID_SUBJECT ?? 'mailto:admin@localhost.invalid', publicKey: e.VAPID_PUBLIC_KEY as string, privateKey: e.VAPID_PRIVATE_KEY as string }, // prettier-ignore
		TTL: 3600,
		timeout: SEND_TIMEOUT_MS, // one slow endpoint must not hold the whole reminder queue
		urgency: 'high' as const, // FCM 'normal' waits for a sleeping Android phone to wake: reminders came late or not at all
	};
	const results = await Promise.allSettled(
		liveSubs.map(async (s) => {
			await webpush.sendNotification(
				{ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
				body,
				options,
			);
		}),
	);
	let sent = 0;
	let failed = 0;
	let error: string | undefined;
	for (const [i, res] of results.entries()) {
		const s = liveSubs[i];
		if (!s) continue;
		if (res.status === 'fulfilled') {
			db().prepare(`UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?`).run(nowUtcIso(), s.id);
			sent++;
		} else {
			const err = res.reason;
			const code = (err as { statusCode?: number }).statusCode;
			if (code === 404 || code === 410)
				db().prepare(`UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?`).run(nowUtcIso(), s.id);
			failed++;
			error = code === 404 || code === 410 ? 'device expired' : code === 401 || code === 403 ? 'push keys rejected' : 'push service error'; // prettier-ignore
			// never log the endpoint or keys (secrets)
			console.error(`[job] push failed: ${code ?? (err as Error).message?.slice(0, 80)}`);
		}
	}
	return { sent, failed, error };
}

// ---------- reminders tick ----------
type Claimed = { id: string; owner_id: string; source_type: Source; source_id: string; rule_kind: string; rel_value: number | null; rel_unit: string | null; due_at: string; attempts: number }; // prettier-ignore

/**
 * Daily agenda digest (card 12, C5/C6, D-V4-13 / D-V4-19 / D-V4-30): one push per local day once the user's time
 * has come. The date is marked only when a live subscription took it; with none (or a failure) it stays unmarked
 * so /api/native can still set the Android alarm and the next tick retries. `send` is injectable for the tests.
 */
export async function runDigests(now = Date.now(), send: typeof pushTo = pushTo): Promise<number> {
	return runDigestsInternal(now, send, stopSeq);
}

async function runDigestsInternal(now: number, send: typeof pushTo, myStop: number): Promise<number> {
	let sent = 0;
	const disabled = new Set(usersRepo.disabledIds());
	for (const u of usersRepo.list()) {
		if (stopSeq !== myStop) break;
		try {
			const date = disabled.has(u.id) ? null : digestDue(u, now);
			if (!date) continue;
			const text = digestText(u, date) as string;
			const res = await send(u.id, { title: text, route: '/today' }); // no body, no reminder row, no undo
			if (res.sent >= 1) {
				meta.set(digestKey(u.id, date), nowUtcIso(now));
				sent++;
			} else if (res.failed) {
				console.error(`[job] digest push failed (retried next tick): ${res.error ?? 'push service error'}`);
			}
		} catch (err) {
			console.error(`[job] digest failed for user ${u.id}: ${(err as Error).message}`);
		}
	}
	if (stopSeq === myStop) purgeDigest(now);
	return sent;
}

export async function tick(now = Date.now()): Promise<number> {
	const p = runTick(now, stopSeq);
	const tracked = p.then(
		() => undefined,
		() => undefined,
	);
	const prev = inFlight;
	const cur = prev ? prev.then(() => tracked) : tracked;
	inFlight = cur;
	try {
		return await p;
	} finally {
		if (inFlight === cur) inFlight = null;
	}
}

async function runTick(now: number, myStop: number): Promise<number> {
	const t = nowUtcIso(now);
	// stuck = the process died mid-send. Count it as a try, so a send that kills the process can't loop forever.
	db()
		.prepare(
			`UPDATE reminders SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= ? THEN 'missed' ELSE 'scheduled' END, last_error = 'stuck' WHERE status = 'processing' AND claimed_at < ?`,
		) // prettier-ignore
		.run(MAX_ATTEMPTS, nowUtcIso(now - STUCK_MS));
	const claimed = db()
		.transaction(() => db().prepare(`UPDATE reminders SET status = 'processing', claimed_at = ? WHERE id IN (SELECT id FROM reminders WHERE status = 'scheduled' AND due_at <= ? AND owner_id NOT IN (SELECT id FROM users WHERE password_hash IS NULL) ORDER BY due_at LIMIT 50) RETURNING *`).all(t, t) as Claimed[])(); // prettier-ignore
	for (let idx = 0; idx < claimed.length; idx++) {
		if (stopSeq !== myStop) {
			try {
				const release = db().prepare(
					`UPDATE reminders SET status = 'scheduled', claimed_at = NULL WHERE id = ? AND status = 'processing'`,
				);
				for (const pending of claimed.slice(idx)) release.run(pending.id);
			} catch (dbErr) {
				console.error(`[job] failed to release pending reminders on stop: ${(dbErr as Error).message}`);
			}
			break;
		}
		const r = claimed[idx];
		if (!r) continue;
		try {
			const info = sourceInfo(r.owner_id, r.source_type, r.source_id);
			const set = (status: string, extra = '') => db().prepare(`UPDATE reminders SET status = ?, sent_at = ?, updated_at = ? ${extra} WHERE id = ?`).run(status, t, t, r.id); // prettier-ignore
			if (!info || !info.live) {
				set('cancelled');
				continue;
			}
			// re-check: a relative reminder follows its source; if it moved later, wait for the new time
			if (r.rule_kind === 'relative' && info.ref && r.rel_value !== null && r.rel_unit) {
				const due = isoPlus(info.ref, -offsetMs(r.rel_value, r.rel_unit as Unit));
				if (Date.parse(due) > now) {
					db().prepare(`UPDATE reminders SET status = 'scheduled', due_at = ? WHERE id = ?`).run(due, r.id);
					continue;
				}
			}
			const prefs = db().prepare(`SELECT notify_planner, notify_keep, notify_pages FROM users WHERE id = ?`).get(r.owner_id) as { notify_planner: number; notify_keep: number; notify_pages: number }; // prettier-ignore
			const on = { planner: prefs.notify_planner, keep: prefs.notify_keep, pages: prefs.notify_pages }[
				info.kind
			];
			if (!on) {
				set('cancelled', ", last_error = 'kind turned off'");
				continue;
			}
			const late = now - Date.parse(r.due_at) > LATE_MS;
			const res = await pushTo(r.owner_id, {
				title: info.title,
				body: late ? 'Missed reminder' : 'Reminder',
				route: r.source_type === 'planner_item' ? `/today?item=${r.source_id}` : info.route,
				reminderId: r.id,
				sourceType: r.source_type,
				sourceId: r.source_id,
			});
			if (res.failed && !res.sent && r.attempts + 1 < MAX_ATTEMPTS) {
				// all devices failed: back off and retry (2, 4, 8, 16 min)
				db().prepare(`UPDATE reminders SET status = 'scheduled', attempts = attempts + 1, due_at = ?, last_error = 'push failed' WHERE id = ?`).run(isoPlus(t, 2 ** (r.attempts + 1) * 60_000), r.id); // prettier-ignore
				continue;
			}
			// in-app always gets it (inbox); "sent" = handed to the push service, never "delivered"
			set(
				late ? 'missed' : 'sent',
				res.failed && !res.sent ? ", last_error = 'push failed, in-app only'" : '',
			);
			advanceRepeating(r.id, r.owner_id, now);
		} catch (err) {
			console.error(`[job] reminder ${r.id} failed: ${(err as Error).message}`);
			try {
				db()
					.prepare(
						`UPDATE reminders SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= ? THEN 'missed' ELSE 'scheduled' END, claimed_at = NULL, last_error = 'error', updated_at = ? WHERE id = ? AND status = 'processing'`,
					)
					.run(MAX_ATTEMPTS, t, r.id);
			} catch (dbErr) {
				console.error(`[job] reminder ${r.id} update failed: ${(dbErr as Error).message}`);
			}
		}
	}
	if (stopSeq === myStop) await runDigestsInternal(now, pushTo, myStop);
	return claimed.length;
}

const STOP_WAIT_MS = SEND_TIMEOUT_MS + 1_000; // a send that lands unrecorded goes out twice; after adapter-node's 30 s for requests; compose stop_grace_period covers both
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let stopped = false;
let stopSeq = 0;
let inFlight: Promise<void> | null = null;
export function start(): void {
	if (timer || env().JOBS_ENABLED !== 'true') return;
	stopped = false;
	timer = setInterval(async () => {
		if (running || stopped) return;
		running = true;
		try {
			await tick();
		} catch (e) {
			console.error(`[job] reminders: ${(e as Error).message}`); // app keeps serving
		} finally {
			running = false;
		}
	}, env().REMINDER_POLL_INTERVAL_MS);
	timer.unref();
}
export async function stop(): Promise<void> {
	stopped = true;
	stopSeq++;
	if (timer) clearInterval(timer);
	timer = null;
	const pending = inFlight;
	if (!pending) return;
	let t: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		pending,
		new Promise<void>((resolve) => {
			t = setTimeout(resolve, STOP_WAIT_MS);
			t.unref();
		}),
	]);
	if (t) clearTimeout(t);
}
export const jobsRunning = () => !!timer;
