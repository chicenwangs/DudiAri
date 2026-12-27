// #587: moving a repeating block's date from Today's row actions must ask This item / This and following /
// All items (like Week does), not silently detach the date.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('Move on a repeating block asks which dates', async ({ page }) => {
	await signIn(page);
	const day = await page.evaluate(() =>
		new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }),
	);
	// a daily block at 09:00 today (KL = UTC+8)
	const id = await page.evaluate(async (day) => {
		const r = await fetch('/api/blocks', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				label: 'Repeat move probe',
				startAt: `${day}T01:00:00Z`,
				endAt: `${day}T02:00:00Z`,
				rrule: 'FREQ=DAILY',
			}),
		});
		return ((await r.json()) as { block: { id: string } }).block.id;
	}, day);
	try {
		await page.goto('/today');
		await page
			.getByRole('group', { name: 'Repeat move probe' })
			.getByRole('button', { name: 'Actions for Repeat move probe' })
			.click();
		await page.getByRole('button', { name: 'Move…' }).click();
		const box = page.getByRole('dialog', { name: 'Move Repeat move probe' });
		await box.getByLabel('Time').fill('11:00');
		await box.getByRole('button', { name: 'Move', exact: true }).click();
		const scope = page.getByRole('alertdialog', { name: /Move repeating block/ });
		await expect(scope).toBeVisible();
		await scope.getByRole('radio', { name: 'All items' }).check();
		await scope.getByRole('button', { name: 'Move' }).click();
		// the whole series moved to 11:00 (03:00Z), not just one detached date
		await expect
			.poll(
				async () =>
					page.evaluate(
						async ({ day }) => {
							const next = new Date(`${day}T12:00:00Z`);
							next.setUTCDate(next.getUTCDate() + 1);
							const to = next.toISOString().slice(0, 10);
							const r = await fetch(`/api/calendar?from=${day}&to=${to}`);
							const j = (await r.json()) as { blocks: { seriesId: string | null; startAt: string }[] };
							return j.blocks.find((b) => b.seriesId)?.startAt ?? null;
						},
						{ day },
					),
				{ timeout: 10_000 },
			)
			.toBe(`${day}T03:00:00Z`);
	} finally {
		await page.evaluate(async (id) => {
			await fetch(`/api/blocks/${id}?scope=all`, { method: 'DELETE' });
		}, id);
	}
});
