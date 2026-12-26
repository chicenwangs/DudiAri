// Pure helpers shared by KeepNote and PageEditor for attachments (#686, #776, #852).

const IMAGE_EXT_BY_MIME: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
};

const KNOWN_EXT = /\.[a-z0-9]{1,5}$/i;

/**
 * Returns the normalized same-origin `/api/attachments/<id>` URL when `href` points at an
 * attachment on this server, otherwise `null`.
 */
export function attachmentUrl(href: string, origin: string): string | null {
	try {
		const url = new URL(href, origin);
		if (url.origin !== origin) return null;
		if (!/^\/api\/attachments\/[^/]+$/.test(url.pathname)) return null;
		return url.pathname;
	} catch {
		return null;
	}
}

/** Ensures a pasted image `File` has a file extension matching its MIME type when missing. */
export function normalizePastedImage(file: File): File {
	const rawName = (file.name || '').trim();
	const generic = !rawName || /^(blob|image)$/i.test(rawName);
	if (!generic && KNOWN_EXT.test(rawName)) return file;
	const mime = (file.type || '').toLowerCase();
	const ext =
		IMAGE_EXT_BY_MIME[mime] ??
		(mime.startsWith('image/')
			? mime
					.slice('image/'.length)
					.replace(/\+xml$/, '')
					.replace(/[^a-z0-9]/g, '')
			: '');
	const base = generic ? 'pasted-image' : rawName.replace(/\.+$/, '');
	const name = ext ? `${base}.${ext}` : base;
	return new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/**
 * Extracts `image/*` files from a paste event's `DataTransfer`.
 * Prefers `items` (handles screenshots / `ClipboardItem` blobs) and falls back to `files`.
 */
export function pastedImages(dt: DataTransfer | null): File[] {
	if (!dt) return [];
	const out: File[] = [];
	if (dt.items && dt.items.length > 0) {
		for (const item of Array.from(dt.items)) {
			if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
			const f = item.getAsFile();
			if (f) out.push(normalizePastedImage(f));
		}
		if (out.length > 0) return out;
	}
	if (dt.files && dt.files.length > 0) {
		for (const f of Array.from(dt.files)) {
			if (!f.type.startsWith('image/')) continue;
			out.push(normalizePastedImage(f));
		}
	}
	return out;
}
