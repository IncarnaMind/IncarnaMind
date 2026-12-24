// Runs a command and fails when anything on the machine meanwhile looks up a name that is neither in
// docs/privacy.md nor a provider's host the User can choose, Chromium's own requests included
// (docs/agents/checks.md):
//
//   node scripts/namesLookedUp.ts npm run test:smoke -- …
//
// For a GitHub-hosted Linux machine, where tcpdump may listen.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The runner's own agent, network and package service, and the Python runtime the build fetches
// (scripts/pythonRuntime.ts).
const MACHINE =
  /(?:^|\.)(?:githubapp\.com|actions\.githubusercontent\.com|blob\.core\.windows\.net|internal\.cloudapp\.net|compute\.internal|ec2\.internal|snapcraft\.io|cdn\.jsdelivr\.net)$/;
// Names no server can have (RFC 2606), which the tests use, and names of one word.
const NOWHERE =
  /(?:^|\.)(?:example|test|invalid|localhost|local)$|(?:^|\.)example\.(?:com|net|org)$|^[^.]+$/;

const PAGE = "docs/privacy.md";
const CATALOG = "src/core/providers/catalog";

/** The Privacy page, and every provider's addresses. */
export const toldPage = (): string =>
  [PAGE, ...readdirSync(CATALOG).map((name) => join(CATALOG, name))]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

/**
 * The names programs asked this machine's resolver for in `lookups`, tcpdump's lines for port 53,
 * that aren't in `page`.
 */
export function namesNotTold(lookups: string, page: string): string[] {
  const told = new Set(page.toLowerCase().match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/g));
  const asked = [
    ...lookups.toLowerCase().matchAll(/ > 127\.0\.0\.53\.53: .* [a-z]+\? (\S+?)\.? /g),
  ].map((found) => found[1] ?? "");
  return [...new Set(asked)]
    .filter((name) => !told.has(name) && !MACHINE.test(name) && !NOWHERE.test(name))
    .sort();
}

async function main([command = "", ...args]: string[]): Promise<number> {
  const listener = spawn("sudo", ["tcpdump", "-i", "any", "-n", "-l", "port", "53"]);
  let lookups = "";
  listener.stdout.setEncoding("utf8").on("data", (text: string) => {
    lookups += text;
  });
  await new Promise<void>((ready, failed) => {
    listener.stderr.setEncoding("utf8").on("data", (text: string) => {
      if (text.includes("listening on")) ready();
    });
    listener.once("error", failed);
    listener.once("exit", (code) => failed(new Error(`tcpdump stopped with code ${code}`)));
  });
  const heardAll = new Promise<void>((done) => listener.once("close", () => done()));
  const run = spawn(command, args, { stdio: "inherit" });
  const status = await new Promise<number>((done) => {
    run.once("exit", (code, signal) => {
      done(code ?? 128 + (signal ? constants.signals[signal] : 0));
    });
  });
  spawnSync("getent", ["hosts", "listener-hears.invalid"]);
  await new Promise((done) => setTimeout(done, 1000));
  spawnSync("sudo", ["pkill", "-x", "tcpdump"]);
  await heardAll;
  if (!lookups.includes("listener-hears.invalid")) throw new Error("tcpdump heard no lookup.");
  const names = namesNotTold(lookups, toldPage());
  for (const name of names) {
    console.log(
      `::error::${name} was looked up while the specs ran, and neither ${PAGE} nor ${CATALOG} names it.`,
    );
  }
  return status || (names.length > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
