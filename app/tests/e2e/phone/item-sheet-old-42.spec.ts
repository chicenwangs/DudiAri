// The Now card with two busy people (docs/v4.2/ITEM-SHEET.md step 5).
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { api, partner, stamp } from '../hardening-3-setup';

test('two people busy at once: both are shown, and "Free until" counts only my own', async ({ browser }) => {
	test.setTimeout(120_000);
	const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL } = test.info().project.use;
	const admin = await browser.newContext({ viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL }); // prettier-ignore
	const boss = await admin.newPage();
	await signIn(boss);
	const ana = await partner(browser, boss, 'Ana Sharer');
	const me = await partner(browser, boss);
	const post = (p: typeof boss, action: string, fields: [string, string][]) =>
		p.evaluate(
			async ({ action, fields }) =>
				(await fetch(`/settings/sharing?/${action}`, { method: 'POST', headers: { 'x-sveltekit-action': 'true' }, body: new URLSearchParams(fields) })).text(), // prettier-ignore
			{ action, fields },
		);
	const made = await post(ana.p, 'make', [['types', 'Blocks'], ['types', 'None'], ['hiddenAs', 'busy'], ['expiry', '24h']]); // prettier-ignore
	await post(me.p, 'redeem', [['code', /LT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(made)![0]]]);
	const tag = stamp();
	// Anchor both the blocks and the browser clocks to midday MYT so CI runs near midnight never push
	// "Free next" (+120 min) onto tomorrow and flip the Now card to "Free for the rest of the day".
	const today = await me.p.evaluate(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)); // prettier-ignore
	const fixed = new Date(`${today}T12:00:00+08:00`);
	await me.p.clock.setFixedTime(fixed);
	const at = (min: number) => new Date(fixed.getTime() + min * 60_000).toISOString().replace('.000', ''); // prettier-ignore
	const block = (p: typeof boss, label: string, from: number, to: number) =>
		api(p, 'POST', '/api/blocks', { label: `${label} ${tag}`, startAt: at(from), endAt: at(to) });
	// hers started first; mine is running too; hers comes before my next
	await block(ana.p, 'Hers now', -30, 30);
	await block(ana.p, 'Hers next', 45, 75);
	await block(me.p, 'Mine now', -15, 30);
	await me.p.goto('/today');
	const card = me.p.getByRole('region', { name: 'Now' });
	await expect(card.locator('.cur')).toHaveCount(2);
	await expect(card).toContainText(`Hers now ${tag}`);
	await expect(card).toContainText(`Mine now ${tag}`);
	// I am free while she is busy: the card says when I am not, and whose the running one is
	const free = await partner(browser, boss);
	const code = await post(ana.p, 'make', [['types', 'Blocks'], ['types', 'None'], ['hiddenAs', 'busy'], ['expiry', '24h']]); // prettier-ignore
	await post(free.p, 'redeem', [['code', /LT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(code)![0]]]);
	await block(free.p, 'Free next', 120, 150);
	await free.p.clock.setFixedTime(fixed);
	await free.p.goto('/today');
	const mine = free.p.getByRole('region', { name: 'Now' });
	await expect(mine.locator('.cur')).toContainText(`Hers now ${tag}`);
	const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit' }).format(new Date(at(120))); // prettier-ignore
	await expect(mine).toContainText(`Free until ${hhmm}`);
	for (const a of [ana, me, free]) await a.ctx.close();
	await admin.close();
});
