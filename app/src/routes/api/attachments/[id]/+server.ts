// Download. Raster images inline, everything else as a download. Private, never cached, never sniffed.
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { api, ApiFail, me } from '$lib/server/http';
import { readable } from '$lib/server/attachments';

type Row = ReturnType<typeof readable>['row'];
function headers(row: Row, inline: boolean) {
	const ascii = row.original_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	return {
		'content-type': row.mime_type,
		'content-length': String(row.byte_size),
		'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
		'x-content-type-options': 'nosniff',
		'cache-control': 'private, no-store',
		'content-security-policy': "default-src 'none'; sandbox",
	};
}

// picture or download? Asked before a tap leaves the page (#686); without it SvelteKit would open the file
export const HEAD = api((e) => {
	const { row, inline } = readable(me(e).id, e.params.id ?? '');
	return new Response(null, { headers: headers(row, inline) });
});

export const GET = api((e) => {
	const { row, path, inline } = readable(me(e).id, e.params.id ?? '');
	try {
		statSync(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
			console.error(`[attachments] missing file on disk for ${row.id}`);
			throw new ApiFail(404, 'not_found', 'Not found');
		}
		throw err;
	}
	return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
		headers: headers(row, inline),
	});
});
