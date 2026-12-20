// Loaded into the app's main process with --require (NODE_OPTIONS): stands in for the system's
// message box, which no test can read or press, keeping what it would have shown and answering
// its cancel button.
const { renameSync, writeFileSync } = require("node:fs");

if (process.type === "browser") {
  const { dialog } = require("electron");
  const file = process.env.INCARNAMIND_UPGRADE_DIALOG_FILE;
  const shown = [];
  const keep = (options) => {
    shown.push(options);
    if (file) {
      writeFileSync(`${file}.tmp`, JSON.stringify(shown, null, 1));
      renameSync(`${file}.tmp`, file);
    }
    return { response: options.cancelId ?? 0, checkboxChecked: false };
  };
  const optionsOf = (args) => args[args.length - 1];
  dialog.showMessageBox = async (...args) => keep(optionsOf(args));
  dialog.showMessageBoxSync = (...args) => keep(optionsOf(args)).response;
  dialog.showErrorBox = (title, content) => {
    keep({ title, message: title, detail: content });
  };
}
