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
// Android launcher: the adaptive foreground (108 dp, no background) and the old square and round icons (48 dp)
const res = join(here, '../mobile/android/app/src/main/res');
for (const [density, k] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]])
	for (const [name, svg, dp, radius] of [
		['ic_launcher_foreground', 'android-foreground.svg', 108, 0], ['ic_launcher', 'logo.svg', 48, 22], ['ic_launcher_round', 'logo.svg', 48, 50]
	]) {
		const page = await browser.newPage({ viewport: { width: dp * k, height: dp * k } });
		await page.goto(pathToFileURL(join(here, 'README.md')).href);
		await page.setContent(`<body style="margin:0"><img src="${pathToFileURL(join(here, svg))}" width="${dp * k}" style="display:block;border-radius:${radius}%">`);
		await page.locator('img').evaluate((i) => i.decode());
		await page.screenshot({ path: join(res, `mipmap-${density}`, name + '.png'), omitBackground: true });
		await page.close();
	}
// Android start picture: the logo in the middle, on the brand's dark blue
const splash = [['drawable', 480, 320]];
for (const [density, w, h] of [['mdpi', 480, 320], ['hdpi', 800, 480], ['xhdpi', 1280, 720], ['xxhdpi', 1600, 960], ['xxxhdpi', 1920, 1280]])
	splash.push([`drawable-land-${density}`, w, h], [`drawable-port-${density}`, h, w]);
for (const [dir, w, h] of splash) {
	const page = await browser.newPage({ viewport: { width: w, height: h } });
	await page.goto(pathToFileURL(join(here, 'README.md')).href);
	await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:#00003d"><img src="${pathToFileURL(join(here, 'logo.svg'))}" width="${Math.round(Math.min(w, h) * 0.3)}">`);
	await page.locator('img').evaluate((i) => i.decode());
	await page.screenshot({ path: join(res, dir, 'splash.png') });
	await page.close();
}
await browser.close();
