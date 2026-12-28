// 4.4 Settings › Features: per-account visibility toggles. Hiding a part never deletes data.
export const FEATURE_KEYS = ['calendar', 'notes', 'pages', 'graph'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type PrimaryFeatureKey = 'calendar' | 'notes' | 'pages';
export const PRIMARY_FEATURES: readonly PrimaryFeatureKey[] = ['calendar', 'notes', 'pages'];

export interface Features {
	calendar: boolean;
	notes: boolean;
	pages: boolean;
	graph: boolean;
}

/** Existing accounts (pre-0015 DB rows with NULL features_json) stay all-ON on update day. */
export const EXISTING_USER_FEATURES: Readonly<Features> = {
	calendar: true,
	notes: true,
	pages: true,
	graph: true,
};

/** New accounts start with Graph OFF and everything else ON. */
export const NEW_USER_FEATURES: Readonly<Features> = {
	calendar: true,
	notes: true,
	pages: true,
	graph: false,
};

export const FEATURE_META: Record<
	FeatureKey,
	{ label: string; desc: string; switchOn: string; shortLabel: string }
> = {
	calendar: {
		label: 'Calendar and Today',
		shortLabel: 'Calendar',
		desc: 'Month, week, planner, reminders',
		switchOn: 'Switch Calendar on',
	},
	notes: {
		label: 'Notes',
		shortLabel: 'Notes',
		desc: 'Quick notes and checklists',
		switchOn: 'Switch Notes on',
	},
	pages: {
		label: 'Pages',
		shortLabel: 'Pages',
		desc: 'Documents, databases, files',
		switchOn: 'Switch Pages on',
	},
	graph: {
		label: 'Graph',
		shortLabel: 'Graph',
		desc: 'How your pages link. Needs Pages.',
		switchOn: 'Switch Graph on',
	},
};

export function resolveFeatures(raw?: Partial<Features> | string | null): Features {
	let obj: Partial<Record<FeatureKey, unknown>> | null = null;
	if (typeof raw === 'string') {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				obj = parsed as Partial<Record<FeatureKey, unknown>>;
			}
		} catch {
			obj = null;
		}
	} else if (raw && typeof raw === 'object') {
		obj = raw;
	}
	const calendar = typeof obj?.calendar === 'boolean' ? obj.calendar : true;
	const notes = typeof obj?.notes === 'boolean' ? obj.notes : true;
	const pages = typeof obj?.pages === 'boolean' ? obj.pages : true;
	const graph = pages && (typeof obj?.graph === 'boolean' ? obj.graph : true);
	return { calendar, notes, pages, graph };
}

export function isLastPrimaryOn(features: Features, key: FeatureKey): boolean {
	if (key === 'graph' || !features[key]) return false;
	return PRIMARY_FEATURES.filter((k) => features[k]).length <= 1;
}

export function validateFeatures(
	next: Features,
): { ok: true; value: Features } | { ok: false; code: 'last_feature'; message: string } {
	const value: Features = {
		calendar: Boolean(next.calendar),
		notes: Boolean(next.notes),
		pages: Boolean(next.pages),
		graph: next.pages ? Boolean(next.graph) : false,
	};
	if (!value.calendar && !value.notes && !value.pages) {
		return {
			ok: false,
			code: 'last_feature',
			message: 'At least one of Calendar and Today, Notes, or Pages must stay on.',
		};
	}
	return { ok: true, value };
}

export function hasFeature(
	user: { features?: Partial<Features> | null } | null | undefined,
	key: FeatureKey,
): boolean {
	return resolveFeatures(user?.features)[key];
}

export function defaultAddTab(features: Features): 'plan' | 'note' | 'page' {
	if (features.calendar) return 'plan';
	if (features.notes) return 'note';
	return 'page';
}

/** where the app opens */
export const homeOf = (f: Features): '/' | '/notes' | '/pages' =>
	f.calendar ? '/' : f.notes ? '/notes' : '/pages';
