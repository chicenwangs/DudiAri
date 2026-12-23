// shared by v4/dialogs-42.spec.ts (desktop) and phone/dialogs-42.spec.ts
import { expect, test, type Locator, type Page } from '@playwright/test';
import * as k from './keep-editor-helpers';

const caret = (row: Locator) =>
	expect.poll(() => row.evaluate((e: HTMLInputElement) => [document.activeElement === e, e.selectionStart])); // prettier-ignore
const values = (page: Page) =>
	k.rows(page).evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value));
const press = async (page: Page, key: string, times: number) => {
	for (let i = 0; i < times; i++) await page.keyboard.press(key);
};
async function caretAtEnd(row: Locator) {
	await row.click();
	await row.press('End');
}

export function listCaretTests(page: () => Page) {
	test('#668 Backspace on an empty row goes to the end of the row above', async () => {
		await k.checklist(page(), ['one', 'two', 'three']);
		const rows = k.rows(page());
		await caretAtEnd(rows.nth(1));
		await page().keyboard.press('Enter');
		await expect(rows).toHaveCount(4);
		await expect(rows.nth(2)).toBeFocused();
		await page().keyboard.press('Backspace');
		await caret(rows.nth(1)).toEqual([true, 3]);
		await press(page(), 'Backspace', 4);
		await expect.poll(() => values(page())).toEqual(['one', 'three']);
		await caret(rows.nth(0)).toEqual([true, 3]);
	});

	test('#668 removing the first row puts the caret at the start of the next', async () => {
		await k.checklist(page(), ['a', 'two']);
		const rows = k.rows(page());
		await caretAtEnd(rows.nth(0));
		await press(page(), 'Backspace', 2);
		await expect(rows).toHaveCount(1);
		await caret(rows.nth(0)).toEqual([true, 0]);
		await press(page(), 'Backspace', 3);
		expect(await values(page())).toEqual(['two']);
	});

	test('#668 the Delete key on an empty row takes no text', async () => {
		await k.checklist(page(), ['one', 'two']);
		const rows = k.rows(page());
		await caretAtEnd(rows.nth(0));
		await page().keyboard.press('Enter');
		await expect(rows.nth(1)).toBeFocused();
		await press(page(), 'Delete', 5);
		expect(await values(page())).toEqual(['one', '', 'two']);
		await expect(rows.nth(1)).toBeFocused();
	});

	test('#668 the row delete button goes to the end of the row above, on phone to no text field', async () => {
		const phone = test.info().project.name.startsWith('phone');
		await k.checklist(page(), ['one', 'two', 'three']);
		const rows = k.rows(page());
		await caretAtEnd(rows.nth(1));
		await k.editor(page()).getByRole('button', { name: 'Delete two' }).click();
		await expect(rows).toHaveCount(2);
		if (!phone) return void (await caret(rows.nth(0)).toEqual([true, 3]));
		// a tap on × closed the keyboard: it must not come back
		const focus = () =>
			page().evaluate(() => {
				const a = document.activeElement as HTMLElement;
				return [!!a.closest('[role="dialog"]'), a.matches('input:not([type=checkbox]), textarea')];
			});
		await expect.poll(focus).toEqual([true, false]);
	});

	test('#668 deleting the only row goes to the add button', async () => {
		await k.checklist(page(), ['solo']);
		await caretAtEnd(k.rows(page()));
		await k.editor(page()).getByRole('button', { name: 'Delete solo' }).click();
		await expect(k.rows(page())).toHaveCount(0);
		await expect(k.editor(page()).getByRole('button', { name: '+ List item' })).toBeFocused();
	});

	test('#668 a text field that goes away never hands the keys to another text field', async () => {
		await k.checklist(page(), ['one', 'two', 'three']);
		await caretAtEnd(k.rows(page()).nth(1));
		await page().evaluate(() => document.activeElement!.closest('li')!.remove());
		await expect
			.poll(() =>
				page().evaluate(() => {
					const a = document.activeElement as HTMLElement;
					return [!!a.closest('[role="dialog"]'), a.matches('input:not([type=checkbox]), textarea')];
				}),
			)
			.toEqual([true, false]);
	});
}
