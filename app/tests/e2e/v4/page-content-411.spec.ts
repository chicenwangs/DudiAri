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
		await page.fill('#u', 'jeremy');
		await page.fill('#dn', 'Jeremy');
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
	test(`#839 what you paste can be saved: ${name}`, async ({ page }) => {
		const got = await pasteAndKeep(page, html, words);
		expect(JSON.stringify(got.doc)).not.toMatch(/"level":[456]/); // small headings become H3
	});
}

test('what you paste can be saved: a picture from this site keeps its picture', async ({ page }) => {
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

test('what you type can be saved: an address the server refuses stays plain text', async ({ page }) => {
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
	const chooser = page.waitForEvent('filechooser'); // listens from the start: on a slow machine it was too late
	await open(page, 'Pick');
	let uploads = 0;
	page.on(
		'request',
		(r) => void (r.method() === 'POST' && r.url().includes('/api/attachments') && uploads++),
	);
	await pm(page).click();
	await page.keyboard.type('/image');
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

// ---------- copy, cut, paste and drag keep every block ----------

type N = { type: string; text?: string; attrs?: Record<string, unknown>; content?: N[] };
/** block ids are new after a paste, and the editor keeps a blank line after a last block that is not text */
function bare(content: unknown[]) {
	const out = JSON.parse(JSON.stringify(content), (k, v: unknown) => {
		if (k === 'id') return undefined;
		if (k === 'attrs' && v && Object.entries(v).every(([a]) => a === 'id')) return undefined;
		return v;
	}) as N[];
	while (out.at(-1)?.type === 'paragraph' && !out.at(-1)?.content) out.pop();
	return out;
}
/** copy or cut the current selection: what the editor puts on the clipboard */
const copy = (page: Page, type: 'copy' | 'cut' = 'copy') =>
	pm(page).evaluate((el, type) => {
		const data = new DataTransfer();
		el.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
		return { html: data.getData('text/html'), text: data.getData('text/plain') };
	}, type);
const upload = (page: Page, name: string, type: string, b64: string) =>
	page.evaluate(
		async ([name, type, b64]) => {
			const body = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
			const r = await fetch(`/api/attachments?name=${name}`, { method: 'POST', headers: { 'content-type': type as string }, body }); // prettier-ignore
			return ((await r.json()) as { attachment: { id: string; url: string } }).attachment;
		},
		[name, type, b64] as const,
	);
const DOT =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = 'JVBERi0xLjQgeA==';
const p = (...content: N[]): N => ({ type: 'paragraph', ...(content.length ? { content } : {}) });
const fileBlock = (url: string, name: string) =>
	p({ type: 'text', text: `📎 ${name}`, marks: [{ type: 'link', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } }] } as N); // prettier-ignore
const cell = (type: string, text: string): N => ({
	type,
	attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
	content: [p(t(text))],
});
const li = (type: string, text: string, attrs?: object): N => ({ type, ...(attrs ? { attrs } : {}), content: [p(t(text))] }) as N; // prettier-ignore

const write = async (page: Page, id: string, content: unknown[]) =>
	api(page, 'PATCH', `/api/pages/${id}`, {
		doc: { type: 'doc', content },
		revision: (await server(page, id)).revision,
	});
type Made = { page: string; db: string };
const KINDS: [string, (page: Page, m: Made) => N[] | Promise<N[]>][] = [
	['text with marks and a break', () => [p({ type: 'text', text: 'bold', marks: [{ type: 'bold' }] } as N, { type: 'hardBreak' }, t('next'))]], // prettier-ignore
	['headings', () => [1, 2, 3].map((level) => ({ type: 'heading', attrs: { level }, content: [t(`h${level}`)] }))], // prettier-ignore
	['lists', () => [{ type: 'bulletList', content: [li('listItem', 'a')] }, { type: 'orderedList', attrs: { start: 3, type: null }, content: [li('listItem', 'b')] }]], // prettier-ignore
	['to-dos', () => [{ type: 'taskList', content: [li('taskItem', 'done', { checked: true }), li('taskItem', 'open', { checked: false })] }]], // prettier-ignore
	['quote, code and line', () => [{ type: 'blockquote', content: [p(t('q'))] }, { type: 'codeBlock', attrs: { language: 'js' }, content: [t('x()')] }, { type: 'horizontalRule' }, p(t('end'))]], // prettier-ignore
	['table', () => [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'h'), cell('tableHeader', 'i')] }, { type: 'tableRow', content: [cell('tableCell', 'c'), cell('tableCell', 'd')] }] }]], // prettier-ignore
	['callout', () => [{ type: 'callout', attrs: { emoji: '🔥', tone: 'red' }, content: [p(t('hot'))] }]],
	['toggle', () => [{ type: 'toggle', attrs: { open: true }, content: [p(t('sum')), p(t('body'))] }]],
	['table of contents', () => [p(t('top')), { type: 'toc' }, p(t('end'))]],
	['page link', (_page, m) => [p(t('see '), { type: 'pageLink', attrs: { pageId: m.page } }, t(' now'))]],
	['database', (_page, m) => [p(t('top')), { type: 'database', attrs: { databaseId: m.db } }, p(t('end'))]],
	['file', async (page) => [fileBlock((await upload(page, 'a.pdf', 'application/pdf', PDF)).url, 'a.pdf')]],
	['image', async (page) => [{ type: 'image', attrs: { src: (await upload(page, 'dot.png', 'image/png', DOT)).url, alt: 'dot', title: null, width: null, height: null } }, p(t('end'))]], // prettier-ignore
];
for (const [name, build] of KINDS) {
	test(`copy and paste keeps every block: ${name}`, async ({ page }) => {
		const target = await mkPage(page, 'Target');
		const source = await mkPage(page, 'Source');
		const d = await api(page, 'POST', '/api/databases', { title: 'D' });
		const db = (d.j as { database: { id: string; pageId: string } }).database;
		made.push(db.pageId);
		const content = await build(page, { page: target, db: db.id });
		const r = await write(page, source, content);
		expect(r.s).toBe(200);
		await show(page, source);
		const stored = bare((await server(page, source)).doc.content);
		await pm(page).focus();
		await page.keyboard.press('ControlOrMeta+a');
		const clip = await copy(page);
		await show(page, target);
		const got = answers(page, target);
		await pm(page).click();
		await paste(page, clip.html, clip.text);
		await expect.poll(() => got.at(-1)).toBe('200');
		await page.waitForTimeout(900);
		expect(got.filter((s) => s !== '200')).toEqual([]);
		await page.reload();
		expect(bare((await server(page, target)).doc.content)).toEqual(stored);
	});
}

test('cut, paste and drag within a page keep the page link', async ({ page }) => {
	const target = await mkPage(page, 'Target');
	const id = await mkPage(page, 'Source');
	const link = { type: 'pageLink', attrs: { pageId: target } };
	const content = [p(t('one '), link as N), p(t('two '))];
	expect((await write(page, id, content)).s).toBe(200);
	await show(page, id);
	const chip = pm(page).locator(`[data-page-link="${target}"]`);
	const stored = async () => bare((await server(page, id)).doc.content);
	const select = () =>
		chip.evaluate((el) => {
			const r = document.createRange();
			r.selectNode(el);
			getSelection()!.removeAllRanges();
			getSelection()!.addRange(r);
		});
	await pm(page).focus();
	await select();
	await page.waitForTimeout(100); // the editor reads the selection
	const clip = await copy(page, 'cut');
	await expect(chip).toHaveCount(0);
	await pm(page).locator('p').nth(1).click();
	await page.keyboard.press('End');
	await page.waitForTimeout(100); // the editor reads the selection
	await paste(page, clip.html, clip.text);
	await expect.poll(stored).toEqual([p(t('one ')), p(t('two '), link as N)]);

	await select(); // drag the selected link
	await page.waitForTimeout(100);
	await chip.dragTo(pm(page).locator('p').first(), { targetPosition: { x: 200, y: 10 } });
	await expect.poll(stored).toEqual([p(t('one '), link as N), p(t('two '))]);
});

test('a foreign block marked as a table of contents keeps its text', async ({ page }) => {
	const got = await pasteAndKeep(
		page,
		'<div data-toc="true"><h2>Kept head</h2><p>Kept body</p></div><div data-toc=""></div><p>tail</p>',
		['Kept head', 'Kept body', 'tail'],
	);
	expect(JSON.stringify(got.doc).match(/"toc"/g)).toHaveLength(1); // the empty one is ours
});

test('a foreign page link, database or callout pasted in can still be saved', async ({ page }) => {
	const got = await pasteAndKeep(
		page,
		'<p>a <a data-page-link="note-1" href="https://example.org">site</a> <a data-page-link="x">bare</a> b</p><div data-database="42"><p>rows</p></div><div data-callout tone="pink" data-tone="pink" databaseid="1"><p>boxed</p></div><div data-toggle open="yes"><p>fold</p></div><p><a pageid="zz" data-page-link="pg_ab12" href="">page</a></p>', // prettier-ignore
		['site', 'bare', 'rows', 'boxed', 'fold'],
	);
	const all = JSON.stringify(got.doc);
	expect(all).toContain('https://example.org');
	expect(all).toContain('"pageId":"pg_ab12"');
	expect(all).not.toMatch(/note-1|"databaseId"|pink|"yes"|zz/);
});

test('#851 an old Image block with a file that is not a picture: delete it, Undo, and it saves', async ({
	page,
}) => {
	// prettier-ignore
	const id = await mkPage(page, 'Old');
	await page.goto('/');
	const att = await upload(page, 'a.pdf', 'application/pdf', PDF);
	storeOld(id, [p(t('before')), { type: 'image', attrs: { src: att.url, alt: 'a' } } as N, p(t('AFTER'))]);
	const db = new Database(join(process.env.E2E_DIR!, 'app.db'));
	db.prepare(`INSERT INTO attachment_refs (id, attachment_id, owner_id, source_type, source_id, created_at) SELECT ?, id, owner_id, 'page_block', ?, '2026-01-01' FROM attachments WHERE id = ?`).run(`ref_${id}`, id, att.id); // prettier-ignore
	db.close();
	await show(page, id);
	const file = pm(page).locator(`a[href="${att.url}"]`);
	await expect(file).toHaveText('📎 a.pdf');
	const got = answers(page, id);
	await pm(page).getByText('AFTER').click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await expect.poll(() => got.length).toBe(1);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(file).toHaveCount(1);
	await expect.poll(() => got.length).toBe(2);
	expect(got).toEqual(['200', '200']);
});

test('a title composed at the limit keeps the character typed', async ({ page }) => {
	const full = 'x'.repeat(299);
	const id = await open(page, full);
	const sent: number[] = [];
	page.on('request', (r) => {
		const title = r.method() === 'PATCH' ? (r.postDataJSON() as { title?: string }).title : undefined;
		if (title !== undefined) sent.push([...title].length);
	});
	const box = page.getByLabel('Page title');
	await box.click();
	await page.keyboard.press('End');
	const cdp = await page.context().newCDPSession(page);
	for (const s of ['n', 'ni', 'nih'])
		await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length });
	await page.waitForTimeout(900); // a pause mid-word saves nothing over the limit
	await cdp.send('Input.insertText', { text: '日本' });
	await expect(box).toHaveValue(full + '日');
	await expect.poll(async () => (await server(page, id)).title).toBe(full + '日');
	expect(sent.filter((n) => n > 300)).toEqual([]);
});
