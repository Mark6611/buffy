import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

// A pretend iPhone, for what exists only in the app: Whoop, and the files in Documents.
// The page is made to believe it is in the app. Capacitor takes
// a page for iOS when `window.webkit.messageHandlers.bridge` is there before its code runs;
// what the shell does next is done here in the same order (JSExport.swift): the Capacitor
// global, the list of native plugins, then Capacitor's OWN native-bridge.js, from
// node_modules. Calls arrive as messages and are answered through Capacitor.fromNative. A
// plugin that is not in the list rejects as "not implemented", which lib/native.ts takes as
// it takes any failure.

const NATIVE_BRIDGE = readFileSync('node_modules/@capacitor/ios/Capacitor/Capacitor/assets/native-bridge.js', 'utf8');

export interface NativeCall {
	type?: string;
	callbackId: string;
	pluginId: string;
	methodName: string;
	options: {
		key?: string;
		value?: string;
		url?: string;
		path?: string;
		data?: string;
		directory?: string;
		from?: string;
		to?: string;
		toDirectory?: string;
	};
}
export interface WhoopAnswer {
	status: number;
	data?: unknown;
}

/** Runs in the page, before anything else. Self-contained: it is sent as text. */
function becomeAnApp() {
	const w = window as unknown as Record<string, any>;
	Object.defineProperty(window, 'webkit', {
		configurable: true,
		value: {
			messageHandlers: {
				bridge: {
					postMessage(call: { type?: string; callbackId: string; pluginId: string; methodName: string }) {
						if (call.pluginId === 'Console') return; // the bridge copies every console line
						const { callbackId, pluginId, methodName } = call;
						void w.__native(call).then((data: unknown) => {
							// null: a listener, on which nothing ever happens
							if (data === null) return;
							const { error } = data as { error?: { message: string; code?: string } };
							w.Capacitor.fromNative(error ? { callbackId, pluginId, methodName, success: false, error } : { callbackId, pluginId, methodName, success: true, data });
						});
					}
				}
			}
		}
	});
	// asked while it starts: should it take over cookies, and fetch? (capacitor.config: no)
	w.prompt = () => 'false';
	const promise = (...names: string[]) => names.map((name) => ({ name, rtype: 'promise' }));
	const listener = [{ name: 'addListener' }, { name: 'removeListener' }];
	w.Capacitor = {
		DEBUG: false,
		isLoggingEnabled: false,
		Plugins: {},
		PluginHeaders: [
			{ name: 'Preferences', methods: promise('get', 'set', 'remove') },
			{ name: 'CapacitorHttp', methods: promise('get', 'delete') },
			{ name: 'App', methods: listener },
			// @capacitor/filesystem's own list (FilesystemPlugin.swift)
			{ name: 'Filesystem', methods: promise('readFile', 'writeFile', 'deleteFile', 'readdir', 'rename') },
			{ name: 'Share', methods: promise('canShare', 'share') }
		]
	};
	w.WEBVIEW_SERVER_URL = location.origin;
	// Buffy's own server, which holds the Whoop secret: never the real one from a test
	const realFetch = window.fetch.bind(window);
	window.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!url.startsWith('https://')) return realFetch(input, init);
		return new Response('{}', { status: await w.__server(url) });
	};
	// Was Start ever on screen in a frame in which the card was not?
	w.__bareFrames = 0;
	const look = () => {
		if (document.querySelector('.tpl-start') && !document.querySelector('[data-whoop]')) w.__bareFrames++;
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
}

/** Home waits 300 ms at most for what the phone has to say (WHOOP_WAIT_MS), and a busy Mac
 *  alone can use that up. For a test of what Home paints when it was told in time. */
export const patientHome = (page: Page) =>
	page.addInitScript(() => {
		const real = window.setTimeout.bind(window);
		window.setTimeout = ((f: () => void, ms?: number) => real(f, ms === 300 ? 20_000 : ms)) as typeof window.setTimeout;
	});

/** The phone and Whoop's servers, as the test wants them. Kept across reloads. */
export class Phone {
	prefs = new Map<string, string>();
	/** how long a native read of the stored connection takes */
	prefsDelayMs = 0;
	/** the app's files: "DOCUMENTS/name" → text */
	files = new Map<string, string>();
	/** when each was written, for the ones whose age matters */
	mtimes = new Map<string, number>();
	/** what the next calls to a file method fail with, e.g. a full disk */
	filesFail: { method: string; message: string } | null = null;
	/** just before a file is read: the owner may be in the Files app */
	beforeRead: (() => void) | null = null;
	/** how long listing the files takes */
	listDelayMs = 0;
	/** or what the nth one of a page waits for */
	beforeList: (nth: number) => Promise<unknown> | void = () => {};
	private lists = 0;
	/** every file call, in order: "rename CACHE/a DOCUMENTS/b" */
	fileLog: string[] = [];
	/** the share sheet: closed by the owner, or used */
	shareCancelled = false;
	/** Whoop's answer to a path; a promise keeps the app waiting for it */
	whoop: (path: string) => WhoopAnswer | Promise<WhoopAnswer> = () => ({ status: 503 });

	async plugIn(page: Page) {
		await page.exposeFunction('__native', async ({ pluginId, methodName, options }: NativeCall) => {
			switch (`${pluginId}.${methodName}`) {
				case 'Preferences.get':
					if (this.prefsDelayMs) await new Promise((r) => setTimeout(r, this.prefsDelayMs));
					return { value: this.prefs.get(options.key!) ?? null };
				case 'Preferences.set':
					this.prefs.set(options.key!, options.value!);
					return {};
				case 'Preferences.remove':
					this.prefs.delete(options.key!);
					return {};
				case 'CapacitorHttp.get':
					return this.whoop(new URL(options.url!).pathname);
				case 'Share.share':
					return this.shareCancelled ? { error: { message: 'Share canceled' } } : { activityType: '' };
			}
			if (pluginId === 'Filesystem') return this.file(methodName, options);
			return null;
		});
		// the token exchange: Whoop has revoked everything it is asked about
		await page.exposeFunction('__server', async () => 400);
		page.on('domcontentloaded', () => (this.lists = 0));
		await page.addInitScript({ content: `(${becomeAnApp.toString()})();\n${NATIVE_BRIDGE}` });
	}

	/** As @capacitor/filesystem answers on iOS, errors and all. */
	private async file(method: string, o: NativeCall['options']) {
		const at = `${o.directory}/${o.path ?? o.from}`;
		const missing = { error: { message: `'${method}' failed because file at '${at}' does not exist.`, code: 'OS-PLUG-FILE-0008' } };
		if (method !== 'readdir') this.fileLog.push(`${method} ${at}${o.to ? ` ${o.toDirectory ?? o.directory}/${o.to}` : ''}`);
		if (this.filesFail?.method === method) return { error: { message: this.filesFail.message, code: 'OS-PLUG-FILE-0013' } };
		switch (method) {
			case 'readdir': {
				if (this.listDelayMs) await new Promise((r) => setTimeout(r, this.listDelayMs));
				await this.beforeList(++this.lists);
				const names = [...this.files.keys()].filter((k) => k.startsWith(`${o.directory}/`));
				return {
					files: names.map((k) => {
						const mtime = this.mtimes.get(k) ?? Date.now();
						return { name: k.slice(k.indexOf('/') + 1), type: 'file', size: this.files.get(k)!.length, ctime: mtime, mtime, uri: `file:///${k}` };
					})
				};
			}
			case 'readFile':
				this.beforeRead?.();
				return this.files.has(at) ? { data: this.files.get(at)! } : missing;
			case 'writeFile':
				this.files.set(at, o.data!);
				return { uri: `file:///${at}` };
			case 'deleteFile':
				return this.files.delete(at) ? {} : missing;
			case 'rename': {
				const text = this.files.get(at);
				if (text === undefined) return missing;
				this.files.delete(at);
				this.files.set(`${o.toDirectory ?? o.directory}/${o.to}`, text);
				return {};
			}
		}
		return null;
	}
	/** The names in Documents: what Files > Buffy shows. */
	documents(): string[] {
		return [...this.files.keys()].filter((k) => k.startsWith('DOCUMENTS/')).map((k) => k.slice(10)).sort();
	}

	connect() {
		this.prefs.set('buffy:whoopTokens', JSON.stringify({ accessToken: 'test', refreshToken: 'test', expiresAtMs: 9e15 }));
	}
}
