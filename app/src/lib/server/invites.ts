// Invite codes + signup (FR-A7). Code shown once, stored as HMAC.
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db, txImmediate } from './db';
import { invites } from './schema';
import { formatCode, hmac, newId, normaliseCode, randomBase32 } from './crypto';
import { hashPassword, passwordSchema } from './auth';
import * as rl from './ratelimit';
import * as usersRepo from './repo/users';
import * as meta from './repo/meta';
import { serial } from './serial';
import { isSetupDone, usernameSchema } from './setup';
import { isoPlus, nowUtcIso } from '$lib/time';
import { USER_COLORS } from '$lib/colors';

const INVITE_DAYS = 7;

export function createInvite(adminId: string): { code: string; id: string; expiresAt: string } {
	const raw = randomBase32(12);
	const now = nowUtcIso();
	const id = newId('inv');
	const expiresAt = isoPlus(now, INVITE_DAYS * 86_400_000);
	db()
		.insert(invites)
		.values({
			id,
			codeHash: hmac(raw),
			label: null,
			createdBy: adminId,
			expiresAt,
			createdAt: now,
		})
		.run();
	return { code: formatCode('INV', raw), id, expiresAt };
}

export function listInvites() {
	return db()
		.select({
			id: invites.id,
			label: invites.label,
			expiresAt: invites.expiresAt,
			usedAt: invites.usedAt,
			usedBy: invites.usedBy,
			revokedAt: invites.revokedAt,
			createdAt: invites.createdAt,
		})
		.from(invites)
		.orderBy(desc(invites.createdAt))
		.all();
}

export function revokeInvite(id: string): boolean {
	return (
		db()
			.update(invites)
			.set({ revokedAt: nowUtcIso() })
			.where(and(eq(invites.id, id), isNull(invites.usedAt), isNull(invites.revokedAt)))
			.run().changes > 0
	);
}

// Sign-ups: new installs start invite-only (setup writes '0'). Installs from before that keep their mode:
// a missing key still means open, so an existing instance does not change under its users.
const SIGNUP_KEY = 'signup_open';
export function signupOpen(): boolean {
	return meta.get(SIGNUP_KEY) !== '0';
}
export function setSignupOpen(open: boolean): void {
	meta.set(SIGNUP_KEY, open ? '1' : '0');
}
/** accounts one IP may create per 15 min while sign-up is open */
const OPEN_PER_IP = 5;
/** open sign-up, all clients together: 20 new accounts per 15 min, then closed for an hour */
const OPEN_ALL_MAX = 20;
const OPEN_ALL_KEY = 'signup:ok:all';

export const signupSchema = z
	.object({
		code: z.string().default(''),
		username: usernameSchema,
		displayName: z.string().trim().min(1, 'Display name needed.').max(60),
		password: passwordSchema,
	})
	.strict();

const MEMBER_COLORS = USER_COLORS.slice(1); // [0] is the admin's
const BAD = 'Invite code not valid.';

export type SignupResult = { ok: true; userId: string } | { ok: false; status: 400 | 429; message: string };

export function signup(input: unknown, ip: string): Promise<SignupResult> {
	// no accounts before the admin exists (else a stranger's sign-up could block /setup for good)
	if (!isSetupDone())
		return Promise.resolve({ ok: false, status: 400, message: 'Sign-up opens after setup is finished.' });
	// one sign-up at a time per IP: limits are checked and recorded around the argon2 await
	return serial('signup', () => signupOnce(input, rl.ipKey(ip))); // one at a time: global cap below stays exact
}

async function signupOnce(input: unknown, ip: string): Promise<SignupResult> {
	const key = `signup:ip:${ip}`;
	const st = rl.check(key);
	if (st.locked)
		return { ok: false, status: 429, message: `Too many tries. Try again in ${st.minutesLeft} min.` };

	const p = signupSchema.safeParse(input);
	if (!p.success) return { ok: false, status: 400, message: p.error.issues[0]?.message ?? 'Bad input.' };

	if (signupOpen()) {
		const okKey = `signup:ok:${ip}`;
		const made = [rl.check(OPEN_ALL_KEY), rl.check(okKey)].find((x) => x.locked);
		if (made)
			return {
				ok: false,
				status: 429,
				message: `Too many new accounts. Try again in ${made.minutesLeft} min.`,
			};
		if (usersRepo.byUsername(p.data.username)) {
			rl.fail(key, 10); // else anyone can ask for every name
			return { ok: false, status: 400, message: 'Username taken.' };
		}
		const hash = await hashPassword(p.data.password);
		const userId = newId('usr');
		const created = txImmediate(() => {
			if (usersRepo.byUsername(p.data.username)) return false;
			const color = MEMBER_COLORS[(usersRepo.count() - 1 + MEMBER_COLORS.length) % MEMBER_COLORS.length];
			usersRepo.createWithCalendar({
				id: userId,
				username: p.data.username,
				displayName: p.data.displayName,
				passwordHash: hash,
				role: 'member',
				color,
			});
			return true;
		});
		if (!created) return { ok: false, status: 400, message: 'Username taken.' };
		rl.fail(okKey, OPEN_PER_IP);
		rl.fail(OPEN_ALL_KEY, OPEN_ALL_MAX, 60);
		return { ok: true, userId };
	}

	if (!p.data.code.trim()) return { ok: false, status: 400, message: 'Invite code needed.' };
	const norm = normaliseCode(p.data.code, 'INV');
	if (!norm) {
		rl.fail(key, 10);
		return { ok: false, status: 400, message: BAD };
	}
	// code first: "Username taken." only for someone holding a real code (else it is a free username oracle),
	// and no argon2 work for a wrong code
	const live = and(eq(invites.codeHash, hmac(norm)), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, nowUtcIso())); // prettier-ignore
	if (!db().select({ id: invites.id }).from(invites).where(live).get()) {
		rl.fail(key, 10);
		return { ok: false, status: 400, message: BAD };
	}
	if (usersRepo.byUsername(p.data.username)) {
		rl.fail(key, 10);
		return { ok: false, status: 400, message: 'Username taken.' };
	}
	const hash = await hashPassword(p.data.password);
	const now = nowUtcIso();
	const userId = newId('usr');

	const ok = txImmediate((): 'ok' | 'bad' | 'taken' => {
		if (usersRepo.byUsername(p.data.username)) return 'taken';
		const used = db()
			.update(invites)
			.set({ usedAt: now })
			.where(
				and(
					eq(invites.codeHash, hmac(norm)),
					isNull(invites.usedAt),
					isNull(invites.revokedAt),
					gt(invites.expiresAt, now),
				),
			)
			.run().changes;
		if (used !== 1) return 'bad';
		const color = MEMBER_COLORS[(usersRepo.count() - 1 + MEMBER_COLORS.length) % MEMBER_COLORS.length];
		usersRepo.createWithCalendar({
			id: userId,
			username: p.data.username,
			displayName: p.data.displayName,
			passwordHash: hash,
			role: 'member',
			color,
		});
		db()
			.update(invites)
			.set({ usedBy: userId })
			.where(eq(invites.codeHash, hmac(norm)))
			.run();
		return 'ok';
	});
	if (ok === 'taken') return { ok: false, status: 400, message: 'Username taken.' };
	if (ok === 'bad') {
		rl.fail(key, 10);
		return { ok: false, status: 400, message: BAD };
	}
	return { ok: true, userId };
}
