import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Buffy's own iPhone parts (Lock Screen rest, widget, Health, iCloud, the Duo's hinge) hang
// on names that no compiler checks: a plugin that is not registered, or a method missing from
// its list, only rejects as "not implemented", and native.ts takes that as it takes any
// failure. The feature is then silently gone, in the app only.

const APP = 'ios/App/App';
const native = readFileSync('src/lib/native.ts', 'utf8');
/** Swift without its commented-out lines: that is how a registration is lost by hand. */
const code = (path: string) => readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, '');
const controller = code(`${APP}/ViewController.swift`);
const project = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8');
const plugins = readdirSync(APP)
	.filter((f) => f.endsWith('Plugin.swift'))
	.map((file) => {
		const swift = code(`${APP}/${file}`);
		return {
			file,
			swift,
			className: swift.match(/public class (\w+): CAPPlugin/)?.[1] ?? '',
			jsName: swift.match(/let jsName = "(\w+)"/)?.[1] ?? '',
			methods: [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]),
			functions: [...swift.matchAll(/@objc (?:public )?func (\w+)\(_ call: CAPPluginCall\)/g)].map((m) => m[1])
		};
	});
const inJs = [...native.matchAll(/const (\w+) = registerPlugin<\w+>\('(\w+)'\)/g)].map((m) => ({ variable: m[1], jsName: m[2] }));

describe('the iPhone parts are connected', () => {
	it('the same ones on both sides', () => {
		expect(plugins.map((p) => p.jsName).sort()).toEqual(['CloudSync', 'Health', 'Hinge', 'RestActivity', 'WidgetData']);
		expect(inJs.map((p) => p.jsName).sort()).toEqual(plugins.map((p) => p.jsName).sort());
	});

	it.each(plugins)('$file is in the app and registered', ({ file, className }) => {
		expect(controller).toContain(`bridge?.registerPluginInstance(${className}())`);
		expect(project).toContain(`${file} in Sources`);
	});

	it.each(plugins)('$file has every method that native.ts calls', ({ jsName, methods, functions }) => {
		const { variable } = inJs.find((p) => p.jsName === jsName)!;
		const called = [...new Set([...native.matchAll(new RegExp(`\\b${variable}\\.(\\w+)\\(`, 'g'))].map((m) => m[1]))].filter((m) => !/^(add|removeAll)Listeners?$/.test(m));
		expect(called.length).toBeGreaterThan(0);
		for (const m of called) expect(methods, m).toContain(m);
		expect(functions).toEqual(expect.arrayContaining(methods));
	});

	it.each(plugins)('$file sends every event that native.ts listens for', ({ jsName, swift }) => {
		const { variable } = inJs.find((p) => p.jsName === jsName)!;
		for (const [, event] of native.matchAll(new RegExp(`\\b${variable}\\.addListener\\('(\\w+)'`, 'g'))) expect(swift, event).toContain(`notifyListeners("${event}"`);
	});

	it('the Home Screen widget and the Lock Screen one are both in the widget bundle', () => {
		const bundle = code('ios/App/RestWidget/RestWidgetBundle.swift');
		for (const widget of ['BuffyHomeWidget()', 'RestWidgetLiveActivity()']) expect(bundle).toContain(widget);
	});

	it('and the screen that registers them is the one the app opens', () => {
		expect(readFileSync(`${APP}/Base.lproj/Main.storyboard`, 'utf8')).toMatch(/<viewController [^>]*customClass="ViewController" customModule="App"/);
		expect(readFileSync(`${APP}/SceneDelegate.swift`, 'utf8')).toContain('rootViewController = ViewController()');
	});
});
