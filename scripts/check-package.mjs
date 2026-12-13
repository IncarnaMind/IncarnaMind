// Checks what electron-builder packed, after `npm run dist:dir` or `npm run dist`:
//   1. Every app.asar under dist/ holds only out/, node_modules/ and package.json at its
//      top level. Anything else (sources, tests, eval/data, untracked files in the checkout)
//      means the `files` patterns in electron-builder.yml let the whole folder in.
//   2. Each app.asar and each installer is within its size budget.
//   3. Each app has the speech-to-text addon (#136) of its own platform and architecture, and no
//      other, unpacked beside app.asar. On Windows its ONNX Runtime library is the app's own, byte
//      for byte (#2152).
//   4. Each app has what Analyses run with (ADR-0023) in python/ beside app.asar, as
//      packages.json lists it, each wheel and font audited for what it bundles, and the notices
//      beside it credit each of those with its licence text (scripts/pythonNotices.mjs).
//   5. macOS is Apple silicon only (#2199): no app that runs on Intel Macs (lipo reads each one's
//      architectures on macOS), no Intel or universal installer, and latest-mac.yml, which the
//      auto-updater reads, offers arm64 files and nothing else.
//   6. Each macOS and Linux x64 app has python-native/runtime.json beside app.asar, with the size
//      and SHA-256 of the Python run_code downloads on first use (ADR-0025), for its own platform;
//      and no app holds that archive, which is never shipped (npm run python:native).
//   7. Each macOS app has the calendar helper (#190) and the call watcher (#208) beside app.asar,
//      executable and for Apple silicon (lipo reads them on macOS), and no other app has them.
// Usage: node scripts/check-package.mjs [dist-folder]   (default: dist)
// Exit code 1 when a check fails.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { listPackage } from "@electron/asar";
import { speechRuntimes } from "./afterPack.mjs";
import { noticeProblems } from "./pythonNotices.mjs";

const ALLOWED_TOP_LEVEL = new Set(["out", "node_modules", "package.json"]);

// Set from the fixed macOS arm64 build (app.asar 130.8 MB) plus about 20%. The asar holds
// JavaScript and pure-JS dependencies; the native libraries are unpacked beside it.
const MAX_ASAR_BYTES = 157_000_000;
// Each installer's limit: its size in 0.1.0-alpha.5, the 37.5 MB that ADR-0025's packages and
// plot font added to the macOS dmg (229.9 to 267.4 MB, built locally from main and from #2346),
// and about 5 MB, so a mistake of that size trips it. A PR's CI builds no installers; the release
// build is the first to measure the others. The Windows installer measured 242.9 MB in
// 0.1.0-alpha.6's build, 0.9 MB over that estimate, so its limit is that size and about 5 MB.
// The macOS dmg measured 270.1 MB and the zip 262.5 MB in 0.1.0-alpha.9's build (269.4 and
// 261.9 MB in 0.1.0-alpha.8), so their limits are those sizes and about 5 MB.
const MAX_INSTALLER_BYTES = {
	".AppImage": 275_000_000,
	".dmg": 275_000_000,
	".zip": 268_000_000,
	".exe": 248_000_000,
	".deb": 226_000_000,
};

const distDir = resolve(process.argv[2] ?? "dist");
const INSTALLER_EXT = /\.(dmg|zip|exe|AppImage|deb)$/;
/** An installer is at the top of dist/; win-unpacked/IncarnaMind.exe is the app itself. */
const isInstaller = (file) => dirname(file) === distDir && INSTALLER_EXT.test(file);

/** Every file under dir, except what is inside an app.asar.unpacked folder. */
function walk(dir) {
	const found = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "app.asar.unpacked") continue;
			found.push(...walk(path));
		} else {
			found.push(path);
		}
	}
	return found;
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const failures = [];

let files;
try {
	files = walk(distDir);
} catch {
	console.error(`No packaged output at ${distDir}. Run npm run dist:dir first.`);
	process.exit(1);
}

const asars = files.filter((f) => f.endsWith("app.asar"));
if (asars.length === 0) {
	console.error(`No app.asar found under ${distDir}.`);
	process.exit(1);
}

for (const asar of asars) {
	const size = statSync(asar).size;
	const entries = listPackage(asar, { isPack: false });
	const topLevel = new Map();
	for (const entry of entries) {
		const name = entry.replace(/^[\\/]/, "").split(/[\\/]/)[0];
		if (name) topLevel.set(name, (topLevel.get(name) ?? 0) + 1);
	}
	const offenders = [...topLevel.keys()].filter((n) => !ALLOWED_TOP_LEVEL.has(n)).sort();
	console.log(`${asar}: ${mb(size)}, ${entries.length} entries`);
	if (offenders.length > 0) {
		failures.push(
			`${asar} holds files outside out/, node_modules/ and package.json: ${offenders.join(", ")}`,
		);
	}
	if (size > MAX_ASAR_BYTES) {
		failures.push(`${asar} is ${mb(size)}, over the ${mb(MAX_ASAR_BYTES)} budget`);
	}
}

/** The speech package each app should have, from the folder electron-builder put it in. */
function speechPackageFor(asar) {
	if (asar.includes(`${sep}mac-arm64${sep}`)) return "sherpa-onnx-darwin-arm64";
	if (asar.includes(`${sep}win-unpacked${sep}`)) return "sherpa-onnx-win-x64";
	if (asar.includes(`${sep}linux-unpacked${sep}`)) return "sherpa-onnx-linux-x64";
	if (asar.includes(`${sep}linux-arm64-unpacked${sep}`)) return "sherpa-onnx-linux-arm64";
	return null;
}

for (const asar of asars) {
	const expected = speechPackageFor(asar);
	const modules = join(`${asar}.unpacked`, "node_modules");
	let found = [];
	try {
		found = readdirSync(modules).filter((name) => /^sherpa-onnx-(darwin|linux|win)-/.test(name));
	} catch {
		// No unpacked node_modules at all: reported below.
	}
	if (expected && !existsSync(join(modules, expected, "sherpa-onnx.node"))) {
		failures.push(`${asar} has no ${expected}/sherpa-onnx.node unpacked beside it`);
	}
	const others = found.filter((name) => name !== expected);
	if (others.length > 0) {
		failures.push(`${asar} carries another platform's speech package: ${others.join(", ")}`);
	}
	if (expected === "sherpa-onnx-win-x64") {
		for (const { speech, sharedProviders, app } of await speechRuntimes(modules)) {
			if (!existsSync(speech) || !existsSync(app) || !readFileSync(speech).equals(readFileSync(app))) {
				failures.push(`${speech} isn't the app's own ONNX Runtime library (#2152)`);
			}
			if (existsSync(sharedProviders)) {
				failures.push(`${sharedProviders} is the speech package's, beside the app's runtime (#2152)`);
			}
		}
	}
}

for (const asar of asars) {
	const python = join(dirname(asar), "python");
	let listed = [];
	let packages = [];
	let fonts = [];
	try {
		const listing = JSON.parse(readFileSync(join(python, "packages.json"), "utf8"));
		packages = listing.packages;
		fonts = listing.fonts ?? [];
		listed = [...packages.map((each) => each.file), ...fonts];
	} catch {
		failures.push(`${asar} has no python/packages.json beside it`);
		continue;
	}
	const pyodide = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip"];
	const missing = [...pyodide, "pyodide-lock.json", ...listed].filter(
		(name) => !existsSync(join(python, name)),
	);
	if (missing.length > 0) {
		failures.push(`${asar} is missing Python files beside it: ${missing.join(", ")}`);
		continue;
	}
	const notice = readFileSync(join(dirname(asar), "notices", "python.txt"), "utf8");
	for (const problem of noticeProblems(notice, packages, fonts)) failures.push(`${asar}: ${problem}`);
	const rootNotice = join(dirname(asar), "notices", "NOTICE");
	if (!existsSync(rootNotice) || !readFileSync(rootNotice).equals(readFileSync("NOTICE"))) {
		failures.push(`${asar} is missing notices/NOTICE matching root NOTICE`);
	}
}

/** The platform of the Python run_code downloads for the app of `asar`; null where there is none. */
function nativePythonPlatform(asar) {
	if (asar.includes(`${sep}mac-arm64${sep}`)) return "darwin-arm64";
	if (asar.includes(`${sep}linux-unpacked${sep}`)) return "linux-x64";
	return null;
}

for (const asar of asars) {
	const app = join(distDir, relative(distDir, asar).split(sep)[0] ?? "");
	for (const archive of files.filter((file) => file.startsWith(`${app}${sep}`))) {
		if (/^python-runtime-.*\.tar\.zst$/.test(basename(archive))) {
			failures.push(`${archive} is run_code's Python, which the app downloads and never ships`);
		}
	}
	const platform = nativePythonPlatform(asar);
	if (!platform) continue;
	let runtime;
	try {
		runtime = JSON.parse(readFileSync(join(dirname(asar), "python-native", "runtime.json"), "utf8"));
	} catch {
		failures.push(`${asar} has no python-native/runtime.json beside it (npm run python:native)`);
		continue;
	}
	if (!/^[0-9a-f]{64}$/.test(runtime?.sha256) || !Number.isSafeInteger(runtime?.size) || runtime.size <= 0) {
		failures.push(`${asar}: python-native/runtime.json gives no SHA-256 and size for run_code's Python`);
	}
	if (runtime?.platform !== platform) {
		failures.push(`${asar}: python-native/runtime.json is for ${runtime?.platform}, not ${platform}`);
	}
	if (!String(runtime?.url).startsWith("https://")) {
		failures.push(`${asar}: python-native/runtime.json downloads run_code's Python from ${runtime?.url}, not over https`);
	}
}

/** The Mac's own programs beside app.asar, each with what it is called in a failure. */
const MAC_HELPERS = [
	{ file: "calendar-helper", what: "the Mac calendar helper", issue: "#190" },
	{ file: "call-watcher", what: "the Mac call watcher", issue: "#208" },
];

for (const asar of asars) {
	const mac = /^mac(-|$)/.test(relative(distDir, asar).split(sep)[0] ?? "");
	for (const { file, what, issue } of MAC_HELPERS) {
		const helper = join(dirname(asar), file);
		if (!mac) {
			if (existsSync(helper)) failures.push(`${helper} is ${what}, in an app for another system`);
			continue;
		}
		if (!existsSync(helper) || (statSync(helper).mode & 0o111) === 0) {
			failures.push(`${asar} has no executable ${file} beside it (${issue})`);
			continue;
		}
		const lipo = spawnSync("lipo", ["-archs", helper], { encoding: "utf8" });
		if (lipo.status === 0 && lipo.stdout.trim() !== "arm64") {
			failures.push(`${helper} is built for ${lipo.stdout.trim()}, not Apple silicon alone`);
		}
	}
}

for (const file of files.filter(isInstaller)) {
	const size = statSync(file).size;
	const budget = MAX_INSTALLER_BYTES[extname(file)];
	console.log(`${file}: ${mb(size)}`);
	if (size > budget) {
		failures.push(`${file} is ${mb(size)}, over the ${mb(budget)} installer budget`);
	}
}

/**
 * The architectures a macOS app in dist/ runs on: what lipo reads in its executable where lipo
 * runs (macOS), otherwise what its folder's name says. Null for another system's app.
 */
function macArchitectures(asar) {
	const folder = relative(distDir, asar).split(sep)[0] ?? "";
	if (!/^mac(-|$)/.test(folder)) return null;
	const programs = join(dirname(asar), "..", "MacOS");
	const [executable] = existsSync(programs) ? readdirSync(programs) : [];
	if (executable) {
		const lipo = spawnSync("lipo", ["-archs", join(programs, executable)], { encoding: "utf8" });
		if (lipo.status === 0) return lipo.stdout.trim().split(/\s+/);
	}
	return { "mac-arm64": ["arm64"], "mac-universal": ["x86_64", "arm64"] }[folder] ?? ["x86_64"];
}

const intelApps = asars.filter((asar) =>
	(macArchitectures(asar) ?? []).some((architecture) => architecture !== "arm64"),
);
const intelInstallers = files
	.filter(isInstaller)
	.filter((file) => /-mac-(?!arm64\.)/.test(basename(file)));
for (const intel of [...intelApps, ...intelInstallers]) {
	failures.push(`${intel} is for Intel Macs, which aren't supported (#2199)`);
}
const macUpdates = join(distDir, "latest-mac.yml");
if (existsSync(macUpdates)) {
	const offered = [
		...readFileSync(macUpdates, "utf8").matchAll(/^\s*(?:-\s*)?(?:url|path):\s*(\S+)/gm),
	].map(([, file]) => file);
	const notArm = offered.filter((file) => !file.includes("-arm64."));
	if (offered.length === 0) failures.push("latest-mac.yml offers no file to update to");
	if (notArm.length > 0) {
		failures.push(`latest-mac.yml offers files that aren't for Apple silicon: ${notArm.join(", ")}`);
	}
}

if (failures.length > 0) {
	for (const failure of failures) console.error(`FAIL: ${failure}`);
	process.exit(1);
}
console.log("Package contents and sizes are within bounds.");
