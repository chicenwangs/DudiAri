// See https://svelte.dev/docs/kit/types#app.d.ts
import type { Features } from '$lib/features';

declare global {
	namespace App {
		interface SafeUser {
			id: string;
			username: string;
			displayName: string;
			role: 'admin' | 'member';
			color: string;
			timezone: string;
			overlapOn: boolean;
			/** theme to paint now (themeMode resolved against the clock) */
			theme: 'dark' | 'light';
			themeMode: 'dark' | 'light' | 'auto';
			themeLightStart: string;
			themeDarkStart: string;
			planMode: 'night' | 'morning' | 'off' | null;
			tourState: 'new' | 'skipped' | 'done';
			region: 'my' | 'us';
			/** first day of the week; null = from region */
			weekStart: 'mon' | 'sun' | null;
			qaTarget: 'timeline' | 'calendar';
			blockMin: number;
			visibleHours: string;
			hiddenTypes: string[];
			hintsSeen: string[];
			defaultReminder: string | null;
			notifyPlanner: boolean;
			notifyKeep: boolean;
			notifyPages: boolean;
			/** daily digest local HH:MM (card 12); null = off */
			digestTime: string | null;
			/** 4.4 Settings › Features per-account visibility toggles */
			features: Features;
		}
		interface SessionInfo {
			id: string;
			remember: boolean;
			expiresAt: string;
			absoluteExpiresAt: string;
			lastSeenAt: string;
		}
		interface Locals {
			user: SafeUser | null;
			session: SessionInfo | null;
		}
		interface PageState {
			peekId?: string;
			/** Keep: an open note has its own history entry, so Back (or the Android edge swipe) closes it */
			keepNote?: string;
			/** an open sheet, dialog or menu: Back closes it (layers.ts, #91) */
			layer?: number;
		}
		interface Error {
			code: string;
			message: string;
		}
	}
}

export {};
