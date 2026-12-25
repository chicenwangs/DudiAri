// SVG -> PNG at the sizes the app ships: node brand/make-icons.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(join(here, '../app/package.json'))('playwright');
const browser = await chromium.launch();
// Same file names as app/static. Round corners only where the system does not cut its own shape.
for (const [name, size, radius] of [
	['icon-192', 192, 42], ['icon-512', 512, 112], ['icon-maskable-512', 512, 0], ['apple-touch-icon', 180, 0]
]) {
	const page = await browser.newPage({ viewport: { width: size, height: size } });
	await page.goto(pathToFileURL(join(here, 'logo.svg')).href.replace('logo.svg', 'README.md'));
	await page.setContent(`<body style="margin:0"><img src="${pathToFileURL(join(here, 'logo.svg'))}" width="${size}" style="display:block;border-radius:${radius}px">`);
	await page.locator('img').evaluate((i) => i.decode());
	await page.screenshot({ path: join(here, name + '.png'), omitBackground: true });
}
await browser.close();
