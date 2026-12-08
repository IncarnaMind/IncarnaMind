#!/usr/bin/env node
// Builds test-results/stress-note-ui/index.html showing every captured still with structured
// UI/UX comparison notes against docs/designs/ui-reference-facts-2026-12-07.md.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const uiDir = join(root, "test-results", "stress-note-ui");
const manifestPath = join(uiDir, "manifest.json");

if (!existsSync(manifestPath)) {
  console.error(`No manifest found at ${manifestPath}. Run npm run stress:note first.`);
  process.exit(1);
}

const entries = JSON.parse(readFileSync(manifestPath, "utf8"));
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const cards = entries
  .map(
    (item) => `
  <section class="card">
    <div class="meta">
      <span class="tag">${esc(item.caseId)}</span>
      <span class="tag">${esc(item.width)}×${esc(item.height)}</span>
      <span class="tag">${esc(item.lang)}</span>
      <span class="tag">${esc(item.theme)}</span>
      <h2>${esc(item.state)}</h2>
      <p class="notes">${esc(item.notes)}</p>
      <p class="file"><code>stills/${esc(item.file)}</code></p>
    </div>
    <div class="frame">
      <a href="stills/${esc(item.file)}" target="_blank">
        <img src="stills/${esc(item.file)}" alt="${esc(item.state)}" loading="lazy" />
      </a>
    </div>
  </section>`,
  )
  .join("\n");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Note with the User's own AI — UI/UX Stress Review (#4226)</title>
<style>
  :root { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif; color: #17191c; background: #f4f5f7; }
  body { margin: 0; padding: 24px 32px; max-width: 1720px; margin-inline: auto; }
  header { margin-bottom: 24px; }
  h1 { font-size: 24px; margin: 0 0 6px; }
  header p { margin: 0; color: #4a4f57; font-size: 14px; }
  .card { display: grid; grid-template-columns: 340px 1fr; gap: 20px; background: #fff; border: 1px solid #e3e5e9; border-radius: 10px; padding: 16px; margin-bottom: 20px; align-items: start; }
  .meta h2 { font-size: 16px; line-height: 22px; margin: 10px 0 8px; }
  .notes { font-size: 14px; line-height: 20px; color: #3b4048; margin: 0 0 10px; }
  .file { font-size: 12px; color: #656b74; margin: 0; }
  .tag { display: inline-block; font-size: 12px; background: #eef0f3; color: #4a4f57; padding: 2px 8px; border-radius: 999px; margin: 0 4px 4px 0; }
  .frame img { width: 100%; height: auto; border: 1px solid #e3e5e9; border-radius: 6px; display: block; }
  @media (max-width: 1000px) { .card { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <header>
    <h1>Note with the User's own AI — UI/UX Review (#4226)</h1>
    <p>Whole-window captures at 1100 px and 1600 px, English &amp; Simplified Chinese, Light &amp; Dark. Test data only. Total stills: ${entries.length}.</p>
  </header>
  ${cards}
</body>
</html>
`;

const outPath = join(uiDir, "index.html");
writeFileSync(outPath, html, "utf8");
console.log(`Wrote ${outPath} (${entries.length} stills).`);
