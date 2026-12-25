// Download. Raster images inline, everything else as a download. Private, never cached, never sniffed.
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { api, me } from '$lib/server/http';
import { readable } from '$lib/server/attachments';

function attachmentHeaders(
	row: { original_name: string; mime_type: string; byte_size: number },
	inline: boolean,
) {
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

export const HEAD = api((e) => {
	const { row, inline } = readable(me(e).id, e.params.id ?? '');
	return new Response(null, { headers: attachmentHeaders(row, inline) });
});

export const GET = api((e) => {
	const { row, path, inline } = readable(me(e).id, e.params.id ?? '');
	return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
		headers: attachmentHeaders(row, inline),
	});
});
