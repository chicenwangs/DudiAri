import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { api, bad, body, me } from '$lib/server/http';
import * as users from '$lib/server/repo/users';
import { USER_COLORS } from '$lib/colors';
import { MIN_SPAN, parseHours } from '$lib/hours';
import { MAX_TYPES } from '$lib/itemtypes';
import { OFFSETS } from '$lib/remind';
import { zTime } from '$lib/server/validate';
import { recalcOwner } from '$lib/server/reminders';
import { validateFeatures } from '$lib/features';

const isZone = (tz: string) => {
	try {
		new Intl.DateTimeFormat('en', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
};

const schema = z
	.object({
		overlapOn: z.boolean(),
		displayName: z.string().trim().min(1).max(60),
		color: z.enum(USER_COLORS),
		/** v1 header button: a fixed choice */
		theme: z.enum(['dark', 'light']),
		themeMode: z.enum(['dark', 'light', 'auto']),
		themeLightStart: zTime,
		themeDarkStart: zTime,
		planMode: z.enum(['night', 'morning', 'off']).nullable(),
		tourState: z.enum(['new', 'skipped', 'done']),
		timezone: z.string().max(64).refine(isZone, 'unknown timezone'),
		region: z.enum(['my', 'us']),
		/** null = from region */
		weekStart: z.enum(['mon', 'sun']).nullable(),
		qaTarget: z.enum(['timeline', 'calendar']),
		blockMin: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60), z.literal(90)]),
		visibleHours: z
			.string()
			.regex(/^\d{1,2}-\d{1,2}$/)
			.refine((v) => {
				const [s = -1, e = -1] = v.split('-').map(Number);
				return s >= 0 && e <= 24 && e - s >= MIN_SPAN;
			}, 'visible hours out of range'),
		hiddenTypes: z.array(z.string().max(40)).max(MAX_TYPES + 1),
		/** phone gesture hints dismissed (#104); the client sends the whole list */
		hintsSeen: z.array(z.string().regex(/^[a-z-]{1,20}$/)).max(20),
		/** account-level default reminder on new dated items (#72) */
		defaultReminder: z.enum(OFFSETS).nullable(),
		notifyPlanner: z.boolean(),
		notifyKeep: z.boolean(),
		notifyPages: z.boolean(),
		/** card 12: daily digest time, null = off (the client sends 07:30 on the first On) */
		digestTime: zTime.nullable(),
		/** 4.4 Settings › Features visibility toggles */
		features: z
			.object({
				calendar: z.boolean(),
				notes: z.boolean(),
				pages: z.boolean(),
				graph: z.boolean(),
			})
			.partial()
			.strict(),
	})
	.partial()
	.strict();

export const PATCH = api(async (e) => {
	const u = me(e);
	const raw = await body(e, schema);
	const { features: rawFeatures, ...rest } = raw;
	const p: users.Prefs = { ...rest };
	// fixed header choice also moves the mode (leaves Auto)
	if (p.theme && !p.themeMode) p.themeMode = p.theme;
	if (p.themeMode && p.themeMode !== 'auto') p.theme = p.themeMode;
	const light = p.themeLightStart ?? u.themeLightStart;
	const dark = p.themeDarkStart ?? u.themeDarkStart;
	if (light === dark) bad('Light and dark need different start times.', 'same_start'); // D-08
	if (p.visibleHours) {
		const r = parseHours(p.visibleHours);
		p.visibleHours = `${r.start}-${r.end}`;
	}
	if (rawFeatures) {
		const merged = { ...u.features, ...rawFeatures };
		if (rawFeatures.pages === false) merged.graph = false;
		if (rawFeatures.graph === true && !merged.pages) {
			bad('Switch Pages on to use Graph.', 'graph_needs_pages');
		}
		const checked = validateFeatures(merged);
		if (!checked.ok) bad(checked.message, checked.code);
		else p.featuresJson = JSON.stringify(checked.value);
	}
	if (Object.keys(p).length) users.setPrefs(u.id, p);
	// #189: relative reminders follow the new zone's clock
	if (p.timezone) recalcOwner(u.id);
	const row = users.byId(u.id);
	return json({ user: row ? users.safe(row) : null });
});
