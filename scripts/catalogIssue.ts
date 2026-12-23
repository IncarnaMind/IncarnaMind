/**
 * Keeps one issue, "Update the model list", true to the weekly catalog-update workflow
 * (.github/workflows/catalog-update.yml): opens or updates it when models.json differs from the
 * sources, with withdrawn defaults first and a link that opens a pull request from
 * automation/catalog-update, and closes it when nothing differs.
 *
 * Mirrors scripts/nightlyIssue.ts (same GitHub REST API pattern, no extra permissions).
 *
 * Usage:
 *   node scripts/catalogIssue.ts --diff <diff.md>
 *   node scripts/catalogIssue.ts --unchanged
 * Reads GITHUB_TOKEN, GITHUB_REPOSITORY, RUN_URL, BASE_BRANCH (default "main"), and BRANCH
 * (default "automation/catalog-update"). Pass `--dry-run` to print the action and body without
 * calling GitHub.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ISSUE_TITLE = "Update the model list";
export const CLOSE_COMMENT =
  "The sources now match the catalog again, so there is nothing left to change.";
const COLLAPSE_AFTER = 20;
const MAX_BODY = 60_000;

export interface IssueHub {
  openIssue(): Promise<{ number: number; body: string } | null>;
  open(body: string): Promise<void>;
  update(number: number, body: string): Promise<void>;
  close(number: number, comment: string): Promise<void>;
}

export type Plan =
  | { action: "open"; body: string }
  | { action: "update"; number: number; body: string }
  | { action: "close"; number: number; comment: string }
  | { action: "none" };

export interface FormatOptions {
  diff: string;
  repository: string;
  baseBranch: string;
  branch: string;
  runUrl: string;
}

/** Splits `formatDiff` output into `### Heading` sections, preserving their order. */
function splitSections(diff: string): { heading: string; body: string }[] {
  const sections: { heading: string; body: string }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const line of diff.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("### ")) {
      if (current) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
      current = { heading: line.slice(4).trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push({ heading: current.heading, body: current.lines.join("\n").trim() });
  return sections;
}

const isDefaultSection = (heading: string) =>
  heading.startsWith("Withdrawn or deprecated defaults") || heading.startsWith("A default changed");

const isWithdrawnSection = (heading: string) =>
  heading.startsWith("Withdrawn or deprecated defaults");

function renderSection(heading: string, body: string): string {
  const bullets = body.split("\n").filter((line) => line.startsWith("- "));
  if (!isDefaultSection(heading) && bullets.length > COLLAPSE_AFTER) {
    return `<details>\n<summary>${heading}</summary>\n\n${body}\n\n</details>`;
  }
  return `### ${heading}\n\n${body}`;
}

/** Formats the issue body: compare link first, withdrawn defaults before other changes, within GitHub's size limit. */
export function formatIssueBody({
  diff,
  repository,
  baseBranch,
  branch,
  runUrl,
}: FormatOptions): string {
  const compareUrl = `https://github.com/${repository}/compare/${baseBranch}...${branch}?expand=1`;
  const header = [
    `The weekly catalog update regenerated \`src/core/providers/catalog/models.json\` on \`${branch}\` ([run](${runUrl})).`,
    "",
    `[Open a pull request from \`${branch}\`](${compareUrl})`,
    "",
    "Overrides in `overrides.ts` and defaults in `providers.ts` and `presets.ts` are untouched. Nothing changes in the app until a pull request is opened and merged.",
  ].join("\n");

  const sections = splitSections(diff);
  const ordered = [
    ...sections.filter((each) => isWithdrawnSection(each.heading)),
    ...sections.filter((each) => !isWithdrawnSection(each.heading) && isDefaultSection(each.heading)),
    ...sections.filter((each) => !isDefaultSection(each.heading)),
  ];

  const rendered =
    ordered.length > 0
      ? ordered.map((each) => renderSection(each.heading, each.body))
      : [diff.trim()];

  const parts = [header, "## Changes"];
  let length = parts.join("\n\n").length;
  const notice =
    "\n\n*(List shortened to fit GitHub's issue size limit; see the full diff on the branch or in the workflow run.)*";

  for (const block of rendered) {
    const addition = `\n\n${block}`;
    if (length + addition.length + notice.length <= MAX_BODY) {
      parts.push(block);
      length += addition.length;
      continue;
    }
    const remaining = MAX_BODY - length - notice.length - 40;
    if (remaining > 200) {
      const lines = block.split("\n");
      const kept: string[] = [];
      let used = 0;
      for (const line of lines) {
        if (used + line.length + 1 > remaining) break;
        kept.push(line);
        used += line.length + 1;
      }
      if (block.startsWith("<details>") && !kept.at(-1)?.includes("</details>")) {
        kept.push("", "</details>");
      }
      parts.push(kept.join("\n"));
    }
    return `${parts.join("\n\n")}${notice}\n`;
  }
  return `${parts.join("\n\n")}\n`;
}

export function plan(
  changed: boolean,
  body: string | null,
  existing: { number: number; body: string } | null,
): Plan {
  if (!changed) {
    return existing ? { action: "close", number: existing.number, comment: CLOSE_COMMENT } : { action: "none" };
  }
  const text = body ?? "";
  return existing ? { action: "update", number: existing.number, body: text } : { action: "open", body: text };
}

export function githubHub(
  token: string,
  repository: string,
  ask: typeof fetch = fetch,
): IssueHub {
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const response = await ask(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "catalog-update",
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}.`);
    return response;
  };
  return {
    async openIssue() {
      for (let page = 1; page <= 20; page++) {
        const issues = (await (
          await call("GET", `/issues?state=open&per_page=100&page=${page}`)
        ).json()) as { number: number; title: string; body: string | null; pull_request?: unknown }[];
        const found = issues.find((issue) => issue.title === ISSUE_TITLE && !issue.pull_request);
        if (found) return { number: found.number, body: found.body ?? "" };
        if (issues.length < 100) break;
      }
      return null;
    },
    async open(body) {
      await call("POST", "/issues", { title: ISSUE_TITLE, body });
    },
    async update(number, body) {
      await call("PATCH", `/issues/${number}`, { body });
    },
    async close(number, comment) {
      await call("POST", `/issues/${number}/comments`, { body: comment });
      await call("PATCH", `/issues/${number}`, { state: "closed", state_reason: "completed" });
    },
  };
}

export async function apply(
  changed: boolean,
  body: string | null,
  hub: IssueHub,
): Promise<{ plan: Plan; said: string }> {
  const existing = await hub.openIssue();
  const next = plan(changed, body, existing);
  if (next.action === "open") await hub.open(next.body);
  else if (next.action === "update") await hub.update(next.number, next.body);
  else if (next.action === "close") await hub.close(next.number, next.comment);
  const said =
    next.action === "none"
      ? "The catalog is up to date and no issue is open: nothing to do."
      : next.action === "open"
        ? `Opened "${ISSUE_TITLE}".`
        : next.action === "update"
          ? `Updated "${ISSUE_TITLE}" (#${next.number}).`
          : `Closed "${ISSUE_TITLE}" (#${next.number}).`;
  return { plan: next, said };
}

const argument = (args: readonly string[], flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

async function main(args: readonly string[], env: Record<string, string | undefined>) {
  const unchanged = args.includes("--unchanged");
  const diffFile = argument(args, "--diff");
  if (!unchanged && !diffFile) {
    throw new Error("Pass --diff <file> or --unchanged.");
  }
  const repository = env.GITHUB_REPOSITORY ?? "IncarnaMind/IncarnaMind";
  const baseBranch = env.BASE_BRANCH ?? "main";
  const branch = env.BRANCH ?? "automation/catalog-update";
  const runUrl =
    env.RUN_URL ??
    (env.GITHUB_SERVER_URL && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${repository}/actions/runs/${env.GITHUB_RUN_ID}`
      : `https://github.com/${repository}/actions`);
  const body =
    unchanged || !diffFile
      ? null
      : formatIssueBody({
          diff: readFileSync(diffFile, "utf8"),
          repository,
          baseBranch,
          branch,
          runUrl,
        });

  if (args.includes("--dry-run")) {
    console.log(unchanged ? "Action: close (if open) / none" : body);
    return;
  }
  const token = env.GITHUB_TOKEN;
  if (!token || !env.GITHUB_REPOSITORY) {
    throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are needed.");
  }
  const done = await apply(!unchanged, body, githubHub(token, env.GITHUB_REPOSITORY));
  console.log(done.said);
  if (env.GITHUB_STEP_SUMMARY && done.plan.action !== "none") {
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      done.plan.action === "close" ? `${done.said}\n` : `${done.plan.body}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
