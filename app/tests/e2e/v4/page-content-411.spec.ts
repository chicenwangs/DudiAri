// 4.1.1 page content: whatever gets into the editor can be saved (#712 #713 #775 #807 #839 #851 and more).
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { tryLogin } from '../signin';

const PW = 'good pass phrase';
const PASSWORDS = [PW, 'reset pass phrase 1'];

async function signIn(page: Page) {
	await page.goto('/');
	if (page.url().endsWith('/setup')) {
		await page.fill('#tk', 'e2e-setup-token-long-enough');
		await page.fill('#p', PW);
		await page.fill('#cp', PW);
		await page.click('button[type=submit]');
	} else if (page.url().includes('/login')) {
		for (const pw of PASSWORDS) if (await tryLogin(page, pw)) break;
	}
	await expect(page).not.toHaveURL(/\/(setup|login)/);
	const skip = page.getByRole('button', { name: 'Skip tour' });
	await skip.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
	if (await skip.isVisible().catch(() => false)) await skip.click();
}

type Pg = { title: string; revision: number; doc: { content: unknown[] } };
const api = (page: Page, method: string, path: string, body?: unknown) =>
	page.evaluate(
		async ([m, u, b]) => {
			const r = await fetch(u as string, {
				method: m as string,
				headers: { 'content-type': 'application/json' },
				body: b ? JSON.stringify(b) : undefined,
			});
			return { s: r.status, j: await r.json().catch(() => null) };
		},
		[method, path, body ?? null] as const,
	);
const made: string[] = [];
async function mkPage(page: Page, title: string) {
	const r = await api(page, 'POST', '/api/pages', { parentId: null, title });
	expect(r.s).toBe(201);
	const id = (r.j as { page: { id: string } }).page.id;
	made.push(id);
	return id;
}
async function show(page: Page, id: string) {
	await page.goto(`/pages/${id}`);
	await page.waitForLoadState('networkidle');
}
async function open(page: Page, title: string) {
	const id = await mkPage(page, title);
	await show(page, id);
	return id;
}
const server = async (page: Page, id: string) =>
	((await api(page, 'GET', `/api/pages/${id}`)).j as { page: Pg }).page;
const pm = (page: Page) => page.locator('.pm');
const paste = (page: Page, html: string, plain = 'plain') =>
	pm(page).evaluate(
		(el, [h, p]) => {
			const data = new DataTransfer();
			if (h) data.setData('text/html', h);
			data.setData('text/plain', p as string);
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); // prettier-ignore
		},
		[html, plain] as const,
	);
/** every PATCH answer of this page, as status + body */
function answers(page: Page, id: string) {
	const out: string[] = [];
	page.on('response', async (r) => {
		if (r.request().method() !== 'PATCH' || !r.url().endsWith(`/api/pages/${id}`)) return;
		out.push(r.ok() ? '200' : `${r.status()} ${await r.text().catch(() => '')}`);
	});
	page.on('requestfailed', (r) => void (r.method() === 'PATCH' && out.push(`no answer: ${r.failure()?.errorText}`))); // prettier-ignore
	return out;
}
/** paste into a fresh page, wait for the save, reload: all the words are still there */
async function pasteAndKeep(page: Page, html: string, words: string[]) {
	const id = await open(page, 'Paste');
	const got = answers(page, id);
	await pm(page).click();
	await paste(page, html);
	await expect.poll(() => got.length, { message: 'a save was sent' }).toBeGreaterThan(0);
	await page.waitForTimeout(900);
	expect(got.filter((s) => s !== '200')).toEqual([]);
	await page.reload();
	for (const w of words) await expect(pm(page)).toContainText(w);
	return server(page, id);
}
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

const SAMPLES: [string, string, string[]][] = [
	['a tel link', '<p>Call <a href="tel:+60123456789">+60123456789</a> today</p>', ['Call', '+60123456789', 'today']], // prettier-ignore
	['a relative link', '<p><a href="/about">about</a> and <a href="docs/x.html">docs</a></p>', ['about', 'docs']], // prettier-ignore
	['a # link', '<p><a href="#top">back to top</a></p>', ['back to top']],
	['an ftp link', '<p><a href="ftp://host/file">ftpfile</a> <a href="https://example.org">web</a></p>', ['ftpfile', 'web']], // prettier-ignore
	['a javascript link', '<p><a href="javascript:alert(1)">clickme</a></p>', ['clickme']],
	['a link with its own target, rel and class', '<p><a href="https://example.org" target="_self" rel="author external" class="ref">styled link</a></p>', ['styled link']], // prettier-ignore
	['a web picture', '<p>before <img src="https://example.org/pic.png" alt="pic"> after</p>', ['before', 'after']], // prettier-ignore
	['a picture without alt', '<p>one <img src="https://example.org/pic.png"> two</p>', ['one', 'two']],
	['a data: picture', `<p>here <img src="${PIXEL}" alt="d"> there</p>`, ['here', 'there']],
	['headings 1 to 6', '<h1>h-one</h1><h2>h-two</h2><h3>h-three</h3><h4>h-four</h4><h5>h-five</h5><h6 class="x">h-six</h6>', ['h-one', 'h-two', 'h-three', 'h-four', 'h-five', 'h-six']], // prettier-ignore
	['a table with styles and spans', '<table style="width:9px" class="t"><colgroup><col width="80"></colgroup><tr><th colspan="2" style="color:red">head</th></tr><tr><td rowspan="2" align="center">left</td><td data-id="c-1">right</td></tr><tr><td>low</td></tr></table>', ['head', 'left', 'right', 'low']], // prettier-ignore
	['lists in lists', '<ol type="a" start="3"><li>outer<ul><li data-id="Nested-1">middle<ol><li><p data-id="deep-1">inner</p></li></ol></li></ul></li></ol>', ['outer', 'middle', 'inner']], // prettier-ignore
	['text from Word', '<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><!--StartFragment--><h4 style="mso-outline-level:4">word heading</h4><p class="MsoNormal" style="margin:0cm"><span style="font-family:Calibri">word text</span><o:p></o:p></p><p class="MsoNormal"><a href="#_ftn1" name="_ftnref1">footnote</a><img src="file:///C:/Temp/clip.png" width="10"></p><!--EndFragment--></body></html>', ['word heading', 'word text', 'footnote']], // prettier-ignore
	['text from Google Docs', '<b style="font-weight:normal" id="docs-internal-guid-1"><h5 dir="ltr"><span>docs heading</span></h5><p dir="ltr" style="line-height:1.38"><a href="#heading=h.abc"><span>docs link</span></a></p><ul><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span>docs item</span></p></li></ul></b>', ['docs heading', 'docs link', 'docs item']], // prettier-ignore
	['text from a web page', '<article class="post" data-id="article-42"><h2 class="title" style="x:y" data-id="h">web title</h2><p class="lead" data-id="p1">web text <a class="more" rel="bookmark" href="../next">next</a></p><blockquote data-id="q"><p data-id="qp">quoted</p></blockquote><pre><code class="language-js">code()</code></pre></article>', ['web title', 'web text', 'next', 'quoted', 'code()']], // prettier-ignore
	['empty tags', '<p></p><h4></h4><a href="tel:1"></a><ul><li></li></ul><span></span><img><p>real words</p>', ['real words']], // prettier-ignore
	['a link inside a heading', '<h4><a href="/x" class="anchor">linked heading</a></h4>', ['linked heading']],
];

test.beforeEach(async ({ page }) => {
	made.length = 0;
	await signIn(page);
});
test.afterEach(async ({ page }) => {
	for (const id of made) await api(page, 'DELETE', `/api/pages/${id}`);
});

for (const [name, html, words] of SAMPLES) {
	test(`#838 #839 #840 what you paste can be saved: ${name}`, async ({ page }) => {
		const got = await pasteAndKeep(page, html, words);
		expect(JSON.stringify(got.doc)).not.toMatch(/"level":[456]/); // small headings become H3
	});
}

test('#840 what you paste can be saved: a picture from this site keeps its picture', async ({ page }) => {
	await page.goto('/');
	const url = await page.evaluate(async () => {
		const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0)); // prettier-ignore
		const r = await fetch('/api/attachments?name=dot.png', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png }); // prettier-ignore
		return ((await r.json()) as { attachment: { url: string } }).attachment.url;
	});
	const origin = new URL(page.url()).origin;
	const got = await pasteAndKeep(page, `<p>pic <img src="${origin}${url}"> end</p>`, ['pic', 'end']);
	const img = got.doc.content.find((n) => (n as { type: string }).type === 'image');
	expect(img).toMatchObject({ attrs: { src: url, alt: 'Pasted image' } });
});

test('#838 what you type can be saved: an address the server refuses stays plain text', async ({ page }) => {
	const id = await open(page, 'Typed');
	const got = answers(page, id);
	await pm(page).click();
	await page.keyboard.type('get ftp://example.org/a or see example.org now ');
	await page.waitForTimeout(1500);
	expect(got.filter((s) => s !== '200')).toEqual([]);
	expect(got.length).toBeGreaterThan(0);
	await expect(pm(page).locator('a')).toHaveAttribute('href', 'http://example.org');
	await expect
		.poll(async () => JSON.stringify((await server(page, id)).doc))
		.toContain('ftp://example.org/a or see ');
});

test('#712 a page of 5000 blocks near 1 MB can be edited and saved', async ({ page }) => {
	test.setTimeout(240_000);
	const id = await mkPage(page, 'Big');
	await page.goto('/');
	const content = Array.from({ length: 5000 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(140) }] })); // prettier-ignore
	const r = await api(page, 'PATCH', `/api/pages/${id}`, { doc: { type: 'doc', content }, revision: (await server(page, id)).revision }); // prettier-ignore
	expect(r.s).toBe(200);
	await show(page, id);
	const got = answers(page, id);
	await pm(page).locator('p').first().click();
	await page.keyboard.press('Home');
	await page.keyboard.type('EDITED');
	await expect.poll(() => got.length, { timeout: 60_000 }).toBeGreaterThan(0);
	expect(got.filter((s) => s !== '200')).toEqual([]);
	await expect.poll(async () => JSON.stringify((await server(page, id)).doc.content[0]), { timeout: 30_000 }).toContain('EDITED'); // prettier-ignore
});

test('#713 a page too big to send says so, not that you are offline', async ({ page }) => {
	test.setTimeout(180_000);
	await open(page, 'Huge');
	await pm(page).click();
	await paste(page, '', '漢'.repeat(1_500_000));
	const toast = page.locator('.toast').first();
	await expect(toast).toBeVisible({ timeout: 60_000 });
	expect(await page.evaluate(() => navigator.onLine)).toBe(true);
	await expect(toast).toContainText('too big');
	await expect(toast).not.toContainText('offline');
});

/** rows as an older version stored them */
function storeOld(pageId: string, nodes: { type: string }[]) {
	const db = new Database(join(process.env.E2E_DIR!, 'app.db'));
	const owner = (db.prepare('SELECT owner_id AS o FROM pages WHERE id = ?').get(pageId) as { o: string }).o;
	db.prepare('DELETE FROM page_blocks WHERE page_id = ?').run(pageId);
	nodes.forEach(
		(n, i) =>
		db.prepare(`INSERT INTO page_blocks (id, page_id, block_type, position, content_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, '2026-01-01', '2026-01-01', ?)`).run(`pbl_${pageId}_${i}`, pageId, n.type, i, JSON.stringify(n), owner), // prettier-ignore
	);
	db.close();
}
const t = (text: string) => ({ type: 'text', text });
const OLD: [string, { type: string; [k: string]: unknown }[]][] = [
	['#775 a stored toggle with an empty title', [{ type: 'toggle', attrs: { open: true }, content: [{ type: 'paragraph', content: [t('')] }, { type: 'paragraph', content: [t('inside')] }] }, { type: 'paragraph', content: [t('AFTER')] }]], // prettier-ignore
	['#839 a stored level 5 heading', [{ type: 'heading', attrs: { level: 5 }, content: [t('inside')] }, { type: 'paragraph', content: [t('AFTER')] }]], // prettier-ignore
];
for (const [name, nodes] of OLD) {
	test(`${name}: the page opens and saves`, async ({ page }) => {
		const id = await mkPage(page, 'Old');
		storeOld(id, nodes);
		await show(page, id);
		await expect(pm(page)).toContainText('inside');
		await expect(pm(page)).toContainText('AFTER');
		const got = answers(page, id);
		await pm(page).getByText('AFTER').click();
		await page.keyboard.press('End');
		await page.keyboard.type(' more');
		await expect.poll(() => got.at(-1)).toBe('200');
		await expect(pm(page).locator('h5')).toHaveCount(0);
	});
}

test('#851 the Image picker takes pictures only', async ({ page }) => {
	await open(page, 'Pick');
	let uploads = 0;
	page.on(
		'request',
		(r) => void (r.method() === 'POST' && r.url().includes('/api/attachments') && uploads++),
	);
	await pm(page).click();
	await page.keyboard.type('/image');
	const chooser = page.waitForEvent('filechooser');
	await page.keyboard.press('Enter');
	await (await chooser).setFiles({ name: 'doc.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') }); // prettier-ignore
	await expect(page.locator('.toast').first()).toContainText('PNG, JPG, GIF or WebP');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	expect(uploads).toBe(0);
});

test('#807 a title with emoji grows to 300 characters and no further', async ({ page }) => {
	const emoji = '😀'.repeat(151) + 'a';
	const id = await open(page, emoji);
	const box = page.getByLabel('Page title');
	await box.click();
	await page.keyboard.press('End');
	await page.keyboard.type('b');
	await expect(box).toHaveValue(emoji + 'b');
	await expect.poll(async () => (await server(page, id)).title).toBe(emoji + 'b');
	await box.fill('x'.repeat(299));
	await page.keyboard.press('End');
	await page.keyboard.type('yz');
	await expect(box).toHaveValue('x'.repeat(299) + 'y');
	await page.keyboard.press('Home');
	await page.keyboard.type('q'); // full: typing at the front must not eat the end
	await expect(box).toHaveValue('x'.repeat(299) + 'y');
	await expect.poll(async () => (await server(page, id)).title).toBe('x'.repeat(299) + 'y');
});
