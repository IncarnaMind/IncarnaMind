// Third-party licence notices for every npm package bundled into the app's JavaScript and
// stylesheets (because minification drops licence headers). Collected from Vite's bundles during
// `electron-vite build` into resources/notices/bundled.txt (shipped in notices/ beside app.asar)
// and out/bundled-packages.json (checked by scripts/check-package.mjs).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const BAR = "=".repeat(80);
const LICENCE_FILE = /^(licen[cs]e|copying|unlicense)(\..+)?$/i;
const NOTICE_FILE = /^notice(\..+)?$/i;
const README_FILE = /^readme(\..+)?$/i;
const NON_JS_ASSET = /\.(css|woff2?|ttf|otf|eot|svg|png|wasm)(\?|$)/i;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Strips Rollup's virtual prefix and query/hash suffix from a module or asset id. */
export function cleanModuleId(id) {
  let clean = id;
  while (clean.startsWith("\0")) clean = clean.slice(1);
  const cut = clean.search(/[?#]/);
  if (cut >= 0) clean = clean.slice(0, cut);
  return clean;
}

/**
 * Walks up from `filePath` to the nearest npm package root inside `node_modules` whose
 * package.json carries a string name and version. Null for workspace files or virtual ids.
 */
export function findPackageDir(filePath, rootDir) {
  const cleaned = cleanModuleId(filePath);
  if (!cleaned) return null;
  const full = resolve(rootDir, cleaned);
  const normalized = full.replaceAll("\\", "/");
  if (!normalized.includes("/node_modules/")) return null;

  let dir = dirname(full);
  while (dir && dir !== dirname(dir)) {
    const parent = dirname(dir);
    const parentName = basename(parent);
    const grandParentName = basename(dirname(parent));
    const isTopLevelPkg = parentName === "node_modules" && !basename(dir).startsWith("@");
    const isScopedPkg = grandParentName === "node_modules" && parentName.startsWith("@");
    if (isTopLevelPkg || isScopedPkg) {
      const manifestPath = join(dir, "package.json");
      if (existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
          if (typeof manifest.name === "string" && typeof manifest.version === "string") {
            return dir;
          }
        } catch {
          // Ignore unreadable manifests and keep walking up.
        }
      }
    }
    dir = parent;
  }
  return null;
}

function licenseFieldOf(manifest) {
  if (typeof manifest.license === "string" && manifest.license.trim()) {
    return manifest.license.trim();
  }
  if (manifest.license && typeof manifest.license.type === "string") {
    return manifest.license.type.trim();
  }
  if (Array.isArray(manifest.licenses) && manifest.licenses.length > 0) {
    return manifest.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type))
      .filter(Boolean)
      .join(" OR ");
  }
  return "Unknown";
}

function urlOf(manifest) {
  if (typeof manifest.homepage === "string" && /^https?:\/\//i.test(manifest.homepage)) {
    return manifest.homepage.trim();
  }
  const raw =
    typeof manifest.repository === "string"
      ? manifest.repository
      : typeof manifest.repository?.url === "string"
        ? manifest.repository.url
        : "";
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "");
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  if (/^[\w.-]+\/[\w.-]+$/.test(cleaned)) return `https://github.com/${cleaned}`;
  return null;
}

function readmeLicenseSection(dir) {
  const entry = readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && README_FILE.test(item.name))
    .map((item) => item.name)
    .sort(compareText)[0];
  if (!entry) return null;
  const text = readFileSync(join(dir, entry), "utf8").replaceAll("\r\n", "\n");
  const match = text.match(/(?:^|\n)(#{1,6}\s+licen[cs]e\b[^\n]*\n[\s\S]*?)(?=\n#{1,6}\s+\S|$)/i);
  return match?.[1]?.trim() || null;
}

const MIT_TEXT = [
  "Permission is hereby granted, free of charge, to any person obtaining a copy of",
  'this software and associated documentation files (the "Software"), to deal in',
  "the Software without restriction, including without limitation the rights to",
  "use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of",
  "the Software, and to permit persons to whom the Software is furnished to do so,",
  "subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all",
  "copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS",
  "FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR",
  "COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER",
  "IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN",
  "CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.",
].join("\n");

function authorOf(manifest) {
  if (typeof manifest.author === "string" && manifest.author.trim()) return manifest.author.trim();
  if (manifest.author && typeof manifest.author.name === "string" && manifest.author.name.trim()) {
    return manifest.author.name.trim();
  }
  return null;
}

function declaredLicenseFallback(manifest, license, url) {
  if (license === "Unknown") return null;
  const author = authorOf(manifest);
  const meta = [
    `${manifest.name} ${manifest.version} declares ${license} in package.json (no separate LICENSE file in package).`,
    ...(author ? [`Author: ${author}`] : []),
    ...(url ? [`Source: ${url}`] : []),
  ].join("\n");
  return license === "MIT" ? `${meta}\n\nMIT License\n\n${MIT_TEXT}` : meta;
}

/** Reads metadata and licence/notice texts for one installed npm package directory. */
export function readPackageNotice(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  const license = licenseFieldOf(manifest);
  const url = urlOf(manifest);
  const files = readdirSync(packageDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort(compareText);
  const licenceFiles = files.filter((name) => LICENCE_FILE.test(name));
  const noticeFiles = files.filter((name) => NOTICE_FILE.test(name));

  const parts = licenceFiles.map((name) =>
    readFileSync(join(packageDir, name), "utf8").replaceAll("\r\n", "\n").trim(),
  );
  if (parts.length === 0) {
    const fallback = readmeLicenseSection(packageDir) ?? declaredLicenseFallback(manifest, license, url);
    if (fallback) parts.push(fallback);
  }
  const notices = noticeFiles.map((name) =>
    readFileSync(join(packageDir, name), "utf8").replaceAll("\r\n", "\n").trim(),
  );
  const text = [
    ...parts.filter(Boolean),
    ...notices.filter(Boolean).map((body) => `--- NOTICE ---\n\n${body}`),
  ].join("\n\n");

  return {
    name: manifest.name,
    version: manifest.version,
    license,
    url,
    text,
  };
}

/** Formats the combined bundled-packages notice file in the repository's notices/ layout. */
export function formatBundledNotices(entries) {
  const sorted = [...entries].sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.version, b.version),
  );
  const header = [
    "Third-party packages bundled into IncarnaMind's JavaScript and stylesheets.",
    "Minification removes in-file licence headers; the packages included in this build are listed",
    "below, followed by their licence texts.",
    "",
  ];
  const bullets = sorted.map((pkg) => {
    const suffix = pkg.url ? `, ${pkg.url}` : "";
    return `- ${pkg.name} ${pkg.version}: ${pkg.license}${suffix}`;
  });
  const sections = sorted.map((pkg) => `${BAR}\n${pkg.name} ${pkg.version}\n${BAR}\n\n${pkg.text}`);
  return `${[...header, ...bullets, "", "Their licence texts follow.", "", sections.join("\n\n")].join("\n")}\n`;
}

function sectionOf(notice, label) {
  const heading = `\n${BAR}\n${label}\n${BAR}\n`;
  const at = notice.indexOf(heading);
  if (at < 0) return null;
  const from = at + heading.length;
  const next = notice.indexOf(`\n${BAR}\n`, from);
  return notice.slice(from, next < 0 ? undefined : next).trim();
}

/**
 * Checks that `given` (notices/bundled.txt) lists every package in `packages` and includes a
 * non-empty licence section for each. Returns plain-English problems; empty when all are present.
 */
export function bundledNoticeProblems(given, packages) {
  if (!Array.isArray(packages) || packages.length === 0) {
    return ["out/bundled-packages.json lists no bundled packages"];
  }
  const notice = given.replaceAll("\r\n", "\n");
  const lines = notice.split("\n");
  const problems = [];
  const seen = new Set();
  for (const { name, version } of packages) {
    const label = `${name} ${version}`;
    if (seen.has(label)) continue;
    seen.add(label);
    if (!lines.some((line) => line.startsWith(`- ${label}:`))) {
      problems.push(`notices/bundled.txt doesn't list ${label}`);
    }
    const section = sectionOf(notice, label);
    if (!section || section.length < 20) {
      problems.push(`notices/bundled.txt has no licence text for ${label}`);
    }
  }
  return problems;
}

/**
 * Creates a collector shared across electron-vite's main, preload and renderer builds.
 * Each build contributes every node_modules package that landed in its output chunks or assets,
 * and writes resources/notices/bundled.txt plus out/bundled-packages.json.
 */
export function createBundledNoticesCollector(rootDir) {
  const packages = new Map();
  const noticePath = join(rootDir, "resources", "notices", "bundled.txt");
  const manifestPath = join(rootDir, "out", "bundled-packages.json");

  function recordPath(id, baseDir = rootDir) {
    const dir = findPackageDir(id, baseDir) ?? (baseDir === rootDir ? null : findPackageDir(id, rootDir));
    if (!dir) return;
    const info = readPackageNotice(dir);
    const key = `${info.name}@${info.version}`;
    if (!packages.has(key)) packages.set(key, info);
  }

  function flush() {
    const sorted = [...packages.values()].sort(
      (a, b) => compareText(a.name, b.name) || compareText(a.version, b.version),
    );
    const missing = sorted.filter((pkg) => !pkg.text || pkg.text.length < 20);
    if (missing.length > 0) {
      const names = missing.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ");
      throw new Error(`Bundled packages missing licence text: ${names}`);
    }
    mkdirSync(dirname(noticePath), { recursive: true });
    writeFileSync(noticePath, formatBundledNotices(sorted));
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        sorted.map(({ name, version, license }) => ({ name, version, license })),
        null,
        2,
      )}\n`,
    );
  }

  return {
    plugin(targetName) {
      let buildRoot = rootDir;
      return {
        name: `incarnamind:bundled-notices:${targetName}`,
        configResolved(config) {
          buildRoot = config.root || rootDir;
        },
        generateBundle(_options, bundle) {
          for (const item of Object.values(bundle)) {
            if (item.type === "chunk") {
              for (const id of Object.keys(item.modules)) recordPath(id, buildRoot);
            } else if (item.type === "asset") {
              for (const id of item.originalFileNames ?? []) recordPath(id, buildRoot);
            }
          }
          for (const id of this.getModuleIds()) {
            if (NON_JS_ASSET.test(id) || id.includes("?url") || id.includes("?raw")) {
              recordPath(id, buildRoot);
            }
          }
        },
        writeBundle() {
          flush();
        },
      };
    },
  };
}
