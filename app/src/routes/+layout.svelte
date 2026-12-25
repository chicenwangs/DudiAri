<script lang="ts">
	import '@fontsource-variable/inter';
	import '@fontsource-variable/fredoka';
	import '@fontsource/lilita-one';
	import '../app.css';
	import '../duck.css';
	import '../block-notes.css';
	import { closePeek, openItem, peek } from '$lib/client/peek.svelte';
	import AppHeader from '$lib/components/AppHeader.svelte';
	import UndoToast from '$lib/components/UndoToast.svelte';
	import Dialog from '$lib/components/Dialog.svelte';
	import MobileBar from '$lib/components/MobileBar.svelte';
	import PullRefresh from '$lib/components/PullRefresh.svelte';
	import MobileAdd from '$lib/components/MobileAdd.svelte';
	import { addSheet } from '$lib/client/mobile.svelte';
	import ItemPeek from '$lib/components/ItemPeek.svelte';
	import { browser } from '$app/environment';
	import { initHours } from '$lib/client/hours.svelte';
	import { initTypes } from '$lib/client/itemtypes.svelte';
	import { onUndoKey } from '$lib/client/undo.svelte';
	import { watchInbox } from '$lib/client/inbox';
	import { onMount } from 'svelte';
	import { afterNavigate, beforeNavigate, goto, replaceState } from '$app/navigation';
	import { navigating } from '$app/state';
	import { invalidateAll } from '$lib/client/refresh';
	import { leavingPage } from '$lib/client/layers';
	import Tour from '$lib/components/Tour.svelte';
	import { patch, setTabUser, getTabUser, leaveForOtherAccount } from '$lib/client/api';
	import {
		claimQueue,
		closeQueue,
		declineHeld,
		dropDrafts,
		LAST_USER_KEY,
		heldToAsk,
		takeHeld,
		SIGNED_OUT_KEY,
		flushQueue,
		hydrateOfflineQueue,
		markSignOut,
		queued,
		settleSignOut,
		startQueueRetry,
	} from '$lib/client/offline';
	import { showToast } from '$lib/client/toast.svelte';
	import { askConfirm, dialog } from '$lib/client/dialog.svelte';
	import { dropPush, resyncPush } from '$lib/client/push';
	import { shareInbox, signOutNative } from '$lib/client/native';
	import { dropShares, hasShare } from '$lib/client/share';
	let { data, children } = $props();
	// svelte-ignore state_referenced_locally
	if (browser) initHours(data.hours);
	// before any child reads the queue; once per page load, so the tab never turns into another account's
	// svelte-ignore state_referenced_locally
	if (browser) setTabUser(data.user?.id ?? null);
	$effect.pre(() => {
		if (data.user && !getTabUser()) setTabUser(data.user.id);
	});
	// browser only (effects never run in SSR): module state on the server would be shared between users
	$effect.pre(() => initTypes(data.types, data.user?.hiddenTypes ?? []));
	onMount(() => (data.user ? watchInbox() : undefined));
	beforeNavigate(leavingPage); // a link inside a menu or sheet must not be undone by its Back entry (#91)
	// Navigation loading indicator (#546): show after a brief delay so instant hops don't flicker
	let navBar = $state(false);
	let navTimer: ReturnType<typeof setTimeout> | undefined;
	function clearNavBar() {
		clearTimeout(navTimer);
		navTimer = undefined;
		navBar = false;
	}
	// reminder notification tap (#112): /today?item=<id> opens that item's sheet over the screen
	afterNavigate(() => {
		clearNavBar();
		const item = new URLSearchParams(location.search).get('item');
		if (!item) return;
		const u = new URL(location.href);
		u.searchParams.delete('item');
		setTimeout(() => {
			replaceState(u.pathname + u.search + u.hash, {});
			openItem(item);
		});
	});

	// #732: something another app sent is waiting in the Android app: Keep opens it (signed in only)
	async function toShare() {
		if (data.user && (await hasShare()) && location.pathname !== '/keep') await goto('/keep');
	}
	afterNavigate(() => void setTimeout(toShare)); // also after signing in
	onMount(() => {
		if (!shareInbox()) return;
		// tells the app this server takes shares through the plugin, not through the address
		document.cookie = 'lt_share=1; path=/; max-age=2592000; samesite=lax';
		addEventListener('lt:share', toShare);
		return () => removeEventListener('lt:share', toShare);
	});

	// PWA + offline (FEATURES §10, DESIGN §17, #105): shell + last-seen data cache via the service worker,
	// a visible offline / Waiting to sync badge, Keep + planner edits queued offline and sent when back.
	let online = $state(true);
	let serverDown = $state(false); // #773: server unreachable while device stays online (SW served cache)
	let waiting = $state(0);
	const effectiveOnline = $derived(online && !serverDown);
	// #568 review: the warning stays while nothing is queued (page and database edits are not queued offline)
	const badge = $derived(
		!effectiveOnline
			? `Offline · ${waiting ? `Waiting to sync (${waiting})` : "changes aren't saved (Keep notes wait on this device)"}`
			: waiting
				? `Waiting to sync (${waiting})`
				: '',
	);
	/** work saved before the update by nobody we know: ask once per account, never showing it */
	let askedHeld = false; // closed without an answer = asked again at the next page load, not in this visit
	async function askHeld() {
		if (askedHeld || !data.user || !navigator.onLine || serverDown || tourOn || dialog.current) return;
		if (/^\/(login|setup|signup)/.test(location.pathname)) return;
		// not over another dialog, and not while typing: Enter would answer
		if (document.querySelector('[aria-modal="true"]')) return;
		if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
		const n = heldToAsk();
		if (!n) return;
		const [what, them] = n === 1 ? ['change', 'it'] : ['changes', 'them'];
		askedHeld = true;
		const yes = await askConfirm(
			`${n} ${what} made on this device before the update ${n === 1 ? 'is' : 'are'} waiting. Did you make ${them}?`,
			{ ok: `Yes, send ${them}`, cancel: 'No', focusCancel: true, onCancel: declineHeld },
		);
		if (yes) {
			takeHeld();
			void back();
		}
	}
	afterNavigate(() => void setTimeout(askHeld));
	async function back() {
		online = true;
		void askHeld();
		waiting = queued();
		if (!data.user || !waiting) return;
		const r = await flushQueue();
		waiting = queued();
		if (r.sent || r.copies || r.copyFailed || r.planner) serverDown = false;
		if (r.copyFailed) {
			const ok = r.sent || r.copies || r.planner;
			const suffix = ok ? ` (${r.sent + r.planner} synced)` : '';
			showToast(`Couldn't sync ${r.copyFailed} offline ${r.copyFailed === 1 ? 'note' : 'notes'}${suffix}`, {
				kind: 'error',
			});
			if (ok) await invalidateAll();
		} else if (r.sent || r.copies || r.planner) {
			const noteWord = r.sent === 1 ? 'note' : 'notes';
			const msg = r.copies
				? `Back online: ${r.sent} ${noteWord} sent, ${r.copies} kept as "(offline copy)" because they changed elsewhere`
				: r.sent && !r.planner
					? `Back online: ${r.sent} ${noteWord} sent`
					: `Back online: ${r.sent + r.planner} change(s) synced`;
			showToast(msg);
			await invalidateAll();
		}
	}
	onMount(() => {
		navigator.serviceWorker?.register('/sw.js', { scope: '/' }).catch(() => {});
		if (data.user && navigator.serviceWorker) void resyncPush().catch(() => {});
		const wiped = settleSignOut(!!data.user);
		if (claimQueue())
			void dropShares().then((n) => {
				if (n) showToast('Text shared to the app before you signed in was removed. Share it again.');
			});
		// this tab's account is not the one signed in any more: store what is typed, take its text off the screen
		const leave = () => {
			if (leaveForOtherAccount()) location.replace('/');
			else showToast("Signed out, and this device can't store your text. Copy it, then sign in again.", { kind: 'error' }); // prettier-ignore
		};
		const otherAccount = (now: string | null) => !!now && !!getTabUser() && now !== getTabUser();
		const elsewhere = (e: StorageEvent) => {
			if (e.key === LAST_USER_KEY && otherAccount(e.newValue)) return leave();
			// signed out in another tab: clear this one and leave
			const gone = e.key === SIGNED_OUT_KEY ? e.newValue?.split(' ')[0] : undefined;
			const user = getTabUser();
			if (!gone || (user && user !== gone)) return;
			Object.assign(addSheet, { open: false, text: '' }); // closed first: an open sheet writes its draft back
			dropDrafts(gone);
			if (!user) return;
			closeQueue();
			location.replace('/login');
		};
		addEventListener('storage', elsewhere);
		// a form posts as whoever the cookie says: none leaves a tab of another account
		const otherTab = (e: SubmitEvent) => {
			if (!otherAccount(localStorage.getItem(LAST_USER_KEY))) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			leave();
		};
		addEventListener('submit', otherTab, true);
		online = navigator.onLine;
		waiting = queued();
		const probeServer = async () => {
			if (!navigator.onLine) return;
			try {
				const res = await fetch('/healthz', { cache: 'no-store' });
				await res.text().catch(() => {});
				if (!res.ok && res.status >= 500) {
					serverDown = true;
					return;
				}
				const wasDown = serverDown;
				serverDown = false;
				if (wasDown) void back();
			} catch {
				serverDown = true;
			}
		};
		// #671: restore any queued ops from durable storage if WebView lost localStorage on force-stop
		if (!wiped) {
			void hydrateOfflineQueue().then(() => {
				claimQueue(); // what the durable copy brought back
				waiting = queued();
				if (online && !serverDown) void back();
			});
		}
		// #773: detect unreachable server on load even when navigator.onLine is true
		const onSwMsg = (e: MessageEvent) => {
			if (e.data?.type !== 'lt:sw-offline') return;
			if (e.data.offline) {
				serverDown = true;
			} else if (e.data.live && serverDown) {
				serverDown = false;
				void back();
			}
		};
		const onNet = (e: Event) => {
			const ok = (e as CustomEvent<{ ok: boolean }>).detail?.ok;
			if (ok === false) serverDown = true;
			else if (ok === true && serverDown) {
				serverDown = false;
				void back();
			}
		};
		navigator.serviceWorker?.addEventListener('message', onSwMsg);
		navigator.serviceWorker?.controller?.postMessage({ type: 'lt:sw-status' });
		if (online) void probeServer();
		const off = () => (online = false);
		const on = () => {
			online = true;
			// #773: if the server was unreachable, verify via /healthz before clearing the offline badge
			if (serverDown) void probeServer();
			else void back();
		};
		const syncCount = () => (waiting = queued());
		const out = (e: SubmitEvent) => {
			const f = e.target as HTMLFormElement;
			if (!f.action?.endsWith('/logout') || f.dataset.out) return;
			// #612: offline the POST never reaches the server and SvelteKit replaces the app with the error page
			if (!navigator.onLine) {
				e.preventDefault();
				showToast("You're offline. Sign out when you're back online.", { kind: 'error' });
				return;
			}
			markSignOut();
			// a signed-out phone must not keep showing private reminder titles: drop its push first (max 2 s)
			e.preventDefault();
			f.dataset.out = '1';
			const late = new Promise((r) => setTimeout(r, 2000));
			// open editors save what they still hold before the session goes (#288)
			const saves: Promise<unknown>[] = [];
			dispatchEvent(
				new CustomEvent('lt:signout', { detail: { wait: (p: Promise<unknown>) => saves.push(p) } }),
			);
			void Promise.race([
				Promise.all([dropPush().catch(() => {}), signOutNative(), ...saves.map((p) => p.catch(() => {}))]),
				late,
			]).then(() => f.requestSubmit());
		};
		// keyboard opened (the page shrank, interactive-widget=resizes-content): keep the field you type in on screen (#118)
		const keep = () => {
			const f = document.activeElement as HTMLElement | null;
			if (f && (f.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)))
				f.scrollIntoView({ block: 'nearest' });
		};
		const CHUNK_RELOAD_KEY = 'lt_chunk_reload_at';
		const CHUNK_RELOAD_TTL_MS = 20_000;
		const onPreloadError = (e: Event) => {
			if (typeof navigator !== 'undefined' && !navigator.onLine) return;
			try {
				const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
				if (last && Date.now() - last < CHUNK_RELOAD_TTL_MS) return;
				sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
			} catch {
				return;
			}
			e.preventDefault();
			location.reload();
		};
		addEventListener('vite:preloadError', onPreloadError);
		visualViewport?.addEventListener('resize', keep);
		addEventListener('offline', off);
		addEventListener('online', on);
		addEventListener('lt:queue', syncCount);
		addEventListener('lt:net', onNet);
		addEventListener('submit', out, true);
		// #619: the server can come back while the device stayed online: retry the queue, don't wait for an event
		const stopRetry = startQueueRetry(() => void back());
		const probeTimer = setInterval(() => {
			if (serverDown && navigator.onLine) void probeServer();
		}, 30_000);
		return () => {
			stopRetry();
			clearInterval(probeTimer);
			navigator.serviceWorker?.removeEventListener('message', onSwMsg);
			removeEventListener('vite:preloadError', onPreloadError);
			visualViewport?.removeEventListener('resize', keep);
			removeEventListener('storage', elsewhere);
			removeEventListener('submit', otherTab, true);
			removeEventListener('offline', off);
			removeEventListener('online', on);
			removeEventListener('lt:queue', syncCount);
			removeEventListener('lt:net', onNet);
			removeEventListener('submit', out, true);
		};
	});

	$effect(() => {
		if (!navigating.to) {
			clearNavBar();
			return;
		}
		clearTimeout(navTimer);
		navTimer = setTimeout(() => {
			if (navigating.to) navBar = true;
		}, 100);
		return () => clearTimeout(navTimer);
	});

	// welcome tour: once per user, server-side state (FEATURES §11)
	let tourOn = $state(false);
	$effect(() => {
		if (data.user?.tourState === 'new') tourOn = true;
	});
	async function endTour(state: 'done' | 'skipped') {
		tourOn = false;
		await patch('/api/me/prefs', { tourState: state }).catch(() => {});
		await invalidateAll();
		void askHeld();
	}
</script>

{#if navBar}<div class="navload" role="progressbar" aria-label="Loading page"></div>{/if}
{#if data.user}
	<AppHeader user={data.user} />
{/if}
{@render children()}
{#if data.user && peek.id}
	{#key peek.id}
		<ItemPeek id={peek.id} block={peek.block} origin={peek.origin ?? undefined} onclose={closePeek} />
	{/key}
{/if}
{#if data.user}
	<MobileBar />
	<PullRefresh />
	<MobileAdd />
{/if}
<UndoToast />
<Dialog />
{#if badge}<div class="offline" role="status">{badge}</div>{/if}
{#if tourOn && data.user}<Tour onend={endTour} />{/if}
<svelte:window onkeydown={(e) => data.user && onUndoKey(e)} />

<style>
	.navload {
		position: fixed;
		z-index: 200;
		top: 0;
		left: 0;
		right: 0;
		height: 3px;
		pointer-events: none;
		background: color-mix(in srgb, var(--ink) 14%, transparent);
		overflow: hidden;
	}
	.navload::before {
		content: '';
		position: absolute;
		inset: 0;
		width: 40%;
		background: var(--accent, var(--ink));
		animation: lt-navslide 1.1s ease-in-out infinite;
	}
	@keyframes lt-navslide {
		0% {
			transform: translateX(-100%);
		}
		100% {
			transform: translateX(350%);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.navload::before {
			width: 100%;
			animation: none;
		}
	}
	.offline {
		position: fixed;
		z-index: 150;
		top: 8px;
		left: 50%;
		transform: translateX(-50%);
		padding: 6px 14px;
		border-radius: 999px;
		background: var(--exam-edge, #b3261e);
		color: #fff;
		font-size: 13px;
		max-width: calc(100vw - 32px);
		text-align: center;
	}
</style>
