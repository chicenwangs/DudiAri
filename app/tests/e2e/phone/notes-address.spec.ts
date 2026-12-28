// 4.4: Keep is called Notes and lives at /notes; every old /keep link still opens, also offline
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('old /keep links open Notes, online and offline', async ({ page, context }) => {
	await signIn(page);
	await page.goto('/notes');
	await expect(page).toHaveTitle('Notes · DudiAri');
	const made = await page.request.post('/api/keep/notes', {
		data: { title: 'Old link 44', body: 'still here' },
		headers: { origin: new URL(page.url()).origin },
	});
	const id = ((await made.json()) as { note: { id: string } }).note.id;
	for (const [from, to] of [
		['/keep', /\/notes$/],
		['/keep?scope=archive', /\/notes\?scope=archive$/],
		['/keep?text=from%20a%20share', /\/notes/],
	] as const) {
		await page.goto(from);
		await expect(page).toHaveURL(to);
	}
	await expect
		.poll(() =>
			page
				.locator('.note[role="dialog"] textarea, .note[role="dialog"] input')
				.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).join('|')),
		)
		.toContain('from a share');
	await page.goto(`/keep?note=${id}`);
	await expect(page.getByRole('dialog').getByPlaceholder('Title')).toHaveValue('Old link 44');
	// the offline copies were saved under the new address
	await page.goto('/notes');
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
	await page.reload();
	await expect(page.getByText('Old link 44')).toBeVisible();
	await context.setOffline(true);
	await page.goto('/keep');
	await expect(page).toHaveURL(/\/notes$/);
	await expect(page.getByText('Old link 44')).toBeVisible();
	await context.setOffline(false);
	await page.request.delete(`/api/keep/notes/${id}`, { headers: { origin: new URL(page.url()).origin } });
});
