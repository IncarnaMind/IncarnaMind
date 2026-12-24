import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { normalizePath, type Plugin } from "vite";
import { buildId } from "./scripts/buildId";
import { createBundledNoticesCollector } from "./scripts/bundledNotices.mjs";
import { marked } from "./measure/marks.mjs";
import { preparePythonRuntime } from "./scripts/pythonRuntime";

/** Where the renderer finds pdf.js's data files, relative to its page (see src/renderer/src/viewer/pdfjs.ts). */
const PDFJS_DATA_PATH = "pdfjs";

/**
 * pdf.js's data files, loaded at runtime by the Document viewer: character maps
 * for CJK fonts, the standard fonts, and the WebAssembly image decoders (with
 * their licences). Scripting stays off, so its QuickJS sandbox is left out.
 */
const PDFJS_DATA_FOLDERS = ["cmaps", "standard_fonts", "wasm"];

/**
 * The renderer's development port. Two runs on one machine (another checkout, or a test beside a
 * dev server) both start at Vite's 5173, and whatever keeps that address reaches whichever run it
 * finds; a run gives them their own port with INCARNAMIND_DEV_PORT, and a port it cannot have is
 * an error rather than a silent move to another.
 */
const devServerPort = (): number => {
  const given = process.env.INCARNAMIND_DEV_PORT;
  if (given === undefined) return 5173;
  const port = Number(given);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`INCARNAMIND_DEV_PORT must be a port number, not "${given}"`);
  }
  return port;
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".wasm": "application/wasm",
  ".js": "text/javascript",
};

/** Serves pdf.js's data files under /pdfjs/ in development, and copies them there in a build. */
function pdfjsData(): Plugin {
  const packageDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const files = () =>
    PDFJS_DATA_FOLDERS.flatMap((folder) =>
      readdirSync(join(packageDir, folder))
        .filter((name) => !name.startsWith("quickjs"))
        .map((name) => `${folder}/${name}`),
    );

  return {
    name: "incarnamind:pdfjs-data",
    configureServer(server) {
      const available = new Set(files());
      server.middlewares.use(`/${PDFJS_DATA_PATH}/`, (request, response, next) => {
        const name = decodeURIComponent((request.url ?? "").split("?")[0] ?? "").replace(/^\//, "");
        if (!available.has(name)) return next();
        response.setHeader(
          "Content-Type",
          CONTENT_TYPES[extname(name)] ?? "application/octet-stream",
        );
        createReadStream(join(packageDir, name)).pipe(response);
      });
    },
    generateBundle() {
      for (const name of files()) {
        this.emitFile({
          type: "asset",
          fileName: `${PDFJS_DATA_PATH}/${name}`,
          source: readFileSync(join(packageDir, name)),
        });
      }
    },
  };
}

/**
 * The licences of the fonts the renderer bundles (src/renderer/src/fonts.css).
 * All are under the SIL Open Font License 1.1, which asks that every copy of a font
 * comes with it.
 */
const FONT_LICENCES: Readonly<Record<string, string>> = {
  "SourceSerif4-OFL.txt": "@fontsource-variable/source-serif-4/LICENSE",
  "JetBrainsMono-OFL.txt": "@fontsource/jetbrains-mono/LICENSE",
  // Calibri's and Cambria's stand-ins in drawn slides and in Word Notes' look.
  "Carlito-OFL.txt": "@fontsource/carlito/LICENSE",
  "Caladea-OFL.txt": "@fontsource/caladea/LICENSE",
};

/** Copies the bundled fonts' licences into a build, under licenses/. */
function fontLicences(): Plugin {
  const require = createRequire(import.meta.url);
  return {
    name: "incarnamind:font-licences",
    generateBundle() {
      for (const [fileName, licence] of Object.entries(FONT_LICENCES)) {
        this.emitFile({
          type: "asset",
          fileName: `licenses/${fileName}`,
          source: readFileSync(require.resolve(licence)),
        });
      }
    },
  };
}

/**
 * Fills resources/python with what Analyses run with (ADR-0023), before the
 * renderer is built or served: the app ships those files and never fetches one.
 */
function pythonRuntime(): Plugin {
  return {
    name: "incarnamind:python-runtime",
    async buildStart() {
      const { fetched } = await preparePythonRuntime(resolve(__dirname, "resources/python"));
      if (fetched.length > 0) this.info(`Fetched ${fetched.join(", ")} for Analyses`);
    },
  };
}

/** Routes renderer imports of shared i18n and model catalog to their lazy loaders (#2006). */
function lazyRendererModules(): Plugin {
  // Vite's module ids have forward slashes on Windows too.
  const id = (path: string) => normalizePath(resolve(__dirname, path));
  const swaps = new Map([
    [id("src/shared/i18n/index.ts"), id("src/shared/i18n/renderer.ts")],
    [id("src/core/providers/catalog/index.ts"), id("src/core/providers/catalog/renderer.ts")],
  ]);
  const targets = new Set(swaps.values());
  return {
    name: "incarnamind:lazy-renderer-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || targets.has(importer)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved ? (swaps.get(resolved.id) ?? null) : null;
    },
  };
}

function controlMarks(): Plugin {
  const root = normalizePath(resolve(__dirname, "src/renderer"));
  return {
    name: "measure:controls",
    enforce: "pre",
    transform(code, id) {
      const path = normalizePath(id.split("?")[0] ?? "");
      if (!path.startsWith(root)) return null;
      const rel = path.slice(root.length + 1);
      const recorder = `import ${JSON.stringify(normalizePath(resolve(__dirname, "measure/recorder.ts")))};\n`;
      if (rel === "src/main.tsx")
        return `${recorder}import { commands as ctlAll } from "./commands/registry";
import { menuEntries as ctlEntries, menuKinds as ctlKinds } from "./commands/menus";
${marked(code, rel)}
let ctlCount = 0;
setInterval(() => {
  const all = ctlAll.all();
  if (all.length === ctlCount) return;
  ctlCount = all.length;
  (window as any).ctlRegistry({
    commands: all.map((c) => ({ id: c.id, label: typeof c.label === "string" ? c.label : null, palette: c.palette !== false, keys: c.shortcut?.keys ?? null, also: c.shortcut?.also ?? null, alsoOther: c.shortcut?.alsoOther ?? null, macOnly: c.shortcut?.macOnly ?? false, rowKeys: c.rowKeys ?? null })),
    menus: Object.fromEntries(ctlKinds().map((kind) => [kind, ctlEntries(kind).map((e) => e.id)])),
  });
}, 3000);
`;
      if (/(^|\/)main\.tsx$/.test(rel)) return `${recorder}${marked(code, rel)}`;
      return rel.endsWith(".tsx") ? marked(code, rel) : null;
    },
  };
}

// Entry points follow electron-vite's defaults (src/main, src/preload and src/renderer), plus the
// hidden window that records a Meeting's audio: its preload and its page (ADR-0015), the hidden
// window that prints PDF exports (#100), the page of the hidden window that draws a cited page
// (#133), the floating panel during a call (#839), the hidden window that runs Analyses and its
// preload (ADR-0023), the preload of a Canvas an outside agent wrote (#3406), and the shim an
// outside agent starts to reach the app (#351), run by the app's binary as plain Node.
// false leaves the experimental sign-in routes out of the bundle, and their entries out of the window
// (src/core/buildFlags.ts).
const SIGN_IN_ROUTES = { __EXPERIMENTAL_SIGN_IN_ROUTES__: "true" };
const bundledNotices = createBundledNoticesCollector(__dirname);

export default defineConfig({
  main: {
    define: { ...SIGN_IN_ROUTES, __BUILD_ID__: JSON.stringify(buildId(__dirname)) },
    plugins: [bundledNotices.plugin("main")],
    // Minify whitespace and syntax only (preserving identifiers and function names) because
    // Node's built-in source-map loader cannot read .map files inside Electron's app.asar (#4226).
    esbuild: {
      minifyIdentifiers: false,
      minifySyntax: true,
      minifyWhitespace: true,
    },
    build: {
      minify: "esbuild",
      rollupOptions: {
        input: { index: resolve(__dirname, "src/main/index.ts") },
        output: {
          // Already connected agents keep this path in their settings across app updates.
          entryFileNames: ({ name }) =>
            name === "index" || name === "agentShim" ? "[name].js" : "[name]-[hash].js",
          // Keep lazy main chunks beside index.js so `__dirname` stays `out/main` for relative
          // preload, renderer, and build-identity lookups (#2006).
          chunkFileNames: "[name]-[hash].js",
        },
      },
    },
  },
  preload: {
    plugins: [bundledNotices.plugin("preload")],
    esbuild: {
      minifyIdentifiers: false,
      minifySyntax: true,
      minifyWhitespace: true,
    },
    build: {
      minify: "esbuild",
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
          capture: resolve(__dirname, "src/preload/capture.ts"),
          analysis: resolve(__dirname, "src/preload/analysis.ts"),
          canvas: resolve(__dirname, "src/preload/canvas.ts"),
        },
      },
    },
  },
  renderer: {
    define: {
      ...SIGN_IN_ROUTES,
      __APP_VERSION__: JSON.stringify(
        (
          JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
            version: string;
          }
        ).version,
      ),
    },
    plugins: [
      controlMarks(),
      lazyRendererModules(),
      react(),
      tailwindcss(),
      pdfjsData(),
      fontLicences(),
      pythonRuntime(),
      bundledNotices.plugin("renderer"),
    ],
    server: {
      port: devServerPort(),
      strictPort: process.env.INCARNAMIND_DEV_PORT !== undefined,
    },
    // electron-vite leaves the renderer unminified; minified, its JavaScript is half the size
    // to load and parse at every launch.
    build: {
      minify: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
          capture: resolve(__dirname, "src/renderer/capture.html"),
          print: resolve(__dirname, "src/renderer/print.html"),
          citedPage: resolve(__dirname, "src/renderer/citedPage.html"),
          meetingPanel: resolve(__dirname, "src/renderer/meetingPanel.html"),
          permissionGuide: resolve(__dirname, "src/renderer/permissionGuide.html"),
          analysis: resolve(__dirname, "src/renderer/analysis.html"),
        },
      },
    },
  },
});
