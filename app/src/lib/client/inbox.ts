// In-app reminder channel (PRD §8, #112): while the app is open, check for reminders that went off and show each once.
// Actions match the Android notification: Done · Snooze 10 min · Tomorrow; tapping opens that item's sheet.
import { goto } from '$app/navigation';
import { get, post } from './api';
import { calendarChanged } from './bus.svelte';
import { openItem } from './peek.svelte';
import { invalidateAll } from './refresh';
import { actReminder, type ReminderAction } from './reminderAction';
import { showToast, toast } from './toast.svelte';
import { undoLast } from './undo.svelte';

type Hit = {
	id: string;
	title: string;
	route: string;
	sourceType?: string;
	sourceId?: string;
	late: boolean;
	more?: number;
};

async function act(id: string, action: ReminderAction) {
	let undoId: string | undefined;
	const refresh = await actReminder(id, action, async (rid, a) => {
		const r = await post<{ undo?: { id: string } }>(`/api/reminders/${rid}`, { action: a });
		undoId = r.undo?.id;
		return r;
	});
	if (undoId) {
		const u = undoId;
		const msg = { done: 'Marked done', snooze10: 'Snoozed 10 minutes', tomorrow: 'Moved to tomorrow' }[
			action
		];
		showToast(msg, { undo: () => void undoLast(u) });
	}
	if (refresh) {
		calendarChanged();
		await invalidateAll();
	}
}

// two checks at once would mark two reminders seen and show only the later one
let checking = false;
async function check() {
	// #198: one toast slot, so one reminder at a time, and never over an Undo / error still showing
	if (document.visibilityState !== 'visible' || toast.current || checking) return;
	checking = true;
	try {
		const r = await get<{ reminders: Hit[] }>('/api/reminders/inbox');
		for (const h of r.reminders) {
			// this answer was on its way while something else took the one toast slot (an Undo): wait for it to go.
			// The server has already marked the reminder seen, so it is held, never dropped
			while (toast.current) await new Promise((r) => setTimeout(r, 500));
			if (h.more) setTimeout(check, 16_000);
			showToast(`⏰ ${h.title}${h.late ? ' (missed)' : ''}${h.more ? ` · ${h.more} more` : ''}`, {
				ms: 15_000,
				onclick: () => (h.sourceType === 'planner_item' && h.sourceId ? openItem(h.sourceId) : goto(h.route)),
				actions: [
					{ label: 'Done', run: () => act(h.id, 'done') },
					{ label: 'Snooze 10 min', run: () => act(h.id, 'snooze10') },
					{ label: 'Tomorrow', run: () => act(h.id, 'tomorrow') },
				],
			});
		}
	} catch {
		/* offline or signed out: try again next time */
	} finally {
		checking = false;
	}
}
/** start polling (every minute + when the tab comes back); returns a stop function */
export function watchInbox(): () => void {
	void check();
	const t = setInterval(check, 60_000);
	const v = () => void check();
	document.addEventListener('visibilitychange', v);
	return () => {
		clearInterval(t);
		document.removeEventListener('visibilitychange', v);
	};
}
