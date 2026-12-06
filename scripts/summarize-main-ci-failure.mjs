import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const { GITHUB_REPOSITORY, GITHUB_RUN_NUMBER, GITHUB_SHA, GITHUB_STEP_SUMMARY, PREVIOUS_SHA } =
  process.env;

function gh(...args) {
  return JSON.parse(
    execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }),
  );
}

function previousGreenRun() {
  const pageSize = 100;
  for (let page = 1; ; page += 1) {
    const { workflow_runs: runs, total_count: total } = gh(
      "--method",
      "GET",
      `repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs`,
      "-f",
      "branch=main",
      "-f",
      "event=push",
      "-f",
      "status=success",
      "-F",
      `per_page=${pageSize}`,
      "-F",
      `page=${page}`,
    );
    const green = runs
      .filter((run) => run.run_number < Number(GITHUB_RUN_NUMBER))
      .sort((a, b) => b.run_number - a.run_number)[0];
    if (green || runs.length < pageSize || page * pageSize >= total) return green;
  }
}

function mergedPullRequests(commits) {
  const [owner, name] = GITHUB_REPOSITORY.split("/");
  const fields = commits.map((sha, index) => `
    commit${index}: object(expression: ${JSON.stringify(sha)}) {
      ... on Commit {
        oid
        associatedPullRequests(first: 10) {
          nodes { number url title mergedAt baseRefName mergeCommit { oid } }
        }
      }
    }
  `);
  const { data } = gh(
    "graphql",
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-f",
    `query=query($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) { ${fields.join("\n")} }
    }`,
  );
  return Object.values(data.repository).flatMap((commit) =>
    commit.associatedPullRequests.nodes.filter(
      (pr) => pr.mergedAt && pr.baseRefName === "main" && pr.mergeCommit?.oid === commit.oid,
    ),
  );
}

function summary(line = "") {
  appendFileSync(GITHUB_STEP_SUMMARY, `${line}\n`);
}

const green = previousGreenRun();
const base = green?.head_sha ?? PREVIOUS_SHA;
summary("## Pull requests merged since CI last passed on `main`");
summary();
summary(
  green
    ? `Compared with the [last green run](${green.html_url}).`
    : "CI has no earlier green push on `main`. Showing pull requests from this push.",
);
summary();

const commits = execFileSync("git", ["rev-list", "--first-parent", `${base}..${GITHUB_SHA}`], {
  encoding: "utf8",
})
  .trim()
  .split("\n")
  .filter(Boolean);
const listed = new Set();
// Several weeks can pass between green runs. Batch the lookup to stay within the API limits.
for (let start = 0; start < commits.length; start += 50) {
  for (const { number, url, title } of mergedPullRequests(commits.slice(start, start + 50))) {
    if (listed.has(number)) continue;
    listed.add(number);
    const escapedTitle = title
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    summary(`- [#${number}](${url}) <code>${escapedTitle}</code>`);
  }
}
if (listed.size === 0) summary("No merged pull requests were found in this range.");
