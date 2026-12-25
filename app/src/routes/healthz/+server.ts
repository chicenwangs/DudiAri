import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handle, healthy } from '$lib/server/db';
import { jobsRunning } from '$lib/server/jobs';
import { backlog } from '$lib/server/reminders';

// No auth, no setup redirect. Docker HEALTHCHECK + homelab monitor.
export const GET: RequestHandler = () => {
	const dbOk = healthy(handle());
	let reminderBacklog: number | null = null;
	let ok = dbOk;
	if (dbOk) {
		try {
			reminderBacklog = backlog();
		} catch (err) {
			console.error('[healthz] backlog failed:', err instanceof Error ? err.message : String(err));
			ok = false;
		}
	}
	return json(
		{
			ok,
			db: dbOk,
			version: process.env.APP_VERSION ?? 'dev',
			jobs: jobsRunning(),
			reminderBacklog,
		},
		{ status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
	);
};
