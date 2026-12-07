import { createRequire } from "node:module";

// Enable Node source maps synchronously before main.js loads so stack traces resolve to source files and lines (#4226).
process.setSourceMapsEnabled(true);
createRequire(import.meta.url)("./main.js");
