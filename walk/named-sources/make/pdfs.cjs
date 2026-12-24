// electron pdfs.cjs <out>: prints every paper to PDF.
const { app, BrowserWindow } = require("electron");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const out = process.argv.at(-1);
app.setPath("userData", join(out, "..", "..", "..", "..", "out", "named-electron"));
app.dock?.hide();
app.whenReady().then(async () => {
  const { en, zh, paperHtml } = await import("./paperPages.mjs");
  const window = new BrowserWindow({ show: false });
  for (const [folder, papers] of [["papers", en], ["文献", zh]]) {
    mkdirSync(join(out, folder), { recursive: true });
    for (const paper of papers) {
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(paperHtml(paper, folder !== "papers"))}`);
      writeFileSync(join(out, folder, paper.file), await window.webContents.printToPDF({ preferCSSPageSize: true }));
    }
  }
  app.exit(0);
});
