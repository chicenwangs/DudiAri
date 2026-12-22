// node .github/release-notes.mjs <tag> <title file> <text file>
// The GitHub release shows docs/releases/<tag>.md: first line "# <tag>: words" = title, the rest = text.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [tag, titleFile, textFile] = process.argv.slice(2);
const stop = (why) => {
	console.log(`::error::${why}`);
	process.exit(1);
};
const file = `docs/releases/${tag}.md`;
if (!existsSync(file)) stop(`${file} is missing. Write it (docs/releases/README.md), then tag again.`);
const version = JSON.parse(readFileSync('app/package.json', 'utf8')).version;
if (`v${version}` !== tag) stop(`tag ${tag} does not match app/package.json (${version})`);
const [first, ...rest] = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
if (!first.startsWith(`# ${tag}: `)) stop(`the first line of ${file} must be "# ${tag}: two to five words"`);
const text = rest.join('\n').trim();
if (!text) stop(`${file} has no text`);
writeFileSync(titleFile, first.slice(2).trim());
writeFileSync(textFile, `${text}\n`);
