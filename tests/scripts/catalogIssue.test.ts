import { describe, expect, test } from "vitest";
import {
  apply,
  CLOSE_COMMENT,
  formatIssueBody,
  githubHub,
  ISSUE_TITLE,
  type IssueHub,
  plan,
} from "../../scripts/catalogIssue";

const sampleOptions = {
  repository: "IncarnaMind/IncarnaMind",
  baseBranch: "main",
  branch: "automation/catalog-update",
  runUrl: "https://github.com/IncarnaMind/IncarnaMind/actions/runs/12345",
};

describe("catalogIssue body formatting", () => {
  // protects=the weekly catalog issue puts withdrawn defaults first, links straight to opening a pull request from the branch, collapses long model lists, and stays under GitHub's 65,536-character body limit (#4903); fails_when=withdrawn defaults are buried below added models, the compare link is missing, or a large diff overflows GitHub's API limit.
  test("puts withdrawn defaults first, includes the compare link, and collapses long lists", () => {
    const added = Array.from({ length: 25 }, (_, i) => `- openai/model-${i} (Model ${i})`).join(
      "\n",
    );
    const diff = [
      "### A default changed",
      "",
      "- openai answers: gpt-6-luna changed (temperature false -> true)",
      "",
      "### Withdrawn or deprecated defaults",
      "",
      "- together answers: old-model is no longer in the sources",
      "",
      "### New models (25)",
      "",
      added,
      "",
    ].join("\n");

    const body = formatIssueBody({ ...sampleOptions, diff });

    expect(body).toContain(
      "[Open a pull request from `automation/catalog-update`](https://github.com/IncarnaMind/IncarnaMind/compare/main...automation/catalog-update?expand=1)",
    );
    expect(body).toContain(sampleOptions.runUrl);
    expect(body.indexOf("Withdrawn or deprecated defaults")).toBeLessThan(
      body.indexOf("A default changed"),
    );
    expect(body.indexOf("A default changed")).toBeLessThan(
      body.indexOf("<summary>New models (25)"),
    );
    expect(body).toContain("<details>\n<summary>New models (25)</summary>");
    expect(body).not.toContain("<summary>Withdrawn or deprecated defaults");
  });

  test("caps a huge diff safely below GitHub's 65,536-character issue body limit while keeping withdrawn defaults", () => {
    const huge = Array.from(
      { length: 1_500 },
      (_, i) =>
        `- openrouter/provider/very-long-model-name-${i} (Very Long Model Name ${i}, $1 in / $2 out per million tokens, context 1000000)`,
    ).join("\n");
    const diff = [
      "### Withdrawn or deprecated defaults",
      "",
      "- cloudflare answers: @cf/old/model is no longer in the sources",
      "",
      "### New models (1500)",
      "",
      huge,
      "",
    ].join("\n");

    const body = formatIssueBody({ ...sampleOptions, diff });

    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain("@cf/old/model is no longer in the sources");
    expect(body).toContain("List shortened to fit GitHub's issue size limit");
    expect(body).toContain("</details>");
  });
});

describe("catalogIssue lifecycle", () => {
  function memoryHub(initial: { number: number; body: string } | null) {
    let open = initial;
    const calls: string[] = [];
    const hub: IssueHub = {
      openIssue: async () => open,
      open: async (body) => {
        calls.push(`open:${body.length}`);
        open = { number: 4999, body };
      },
      update: async (number, body) => {
        calls.push(`update:${number}:${body.length}`);
        open = { number, body };
      },
      close: async (number, comment) => {
        calls.push(`close:${number}:${comment}`);
        open = null;
      },
    };
    return { hub, calls };
  }

  test("opens one issue when changed and none exists, updates it when open, and closes it when unchanged", async () => {
    const { hub, calls } = memoryHub(null);

    const noop = await apply(false, null, hub);
    expect(noop.plan).toEqual({ action: "none" });
    expect(calls).toEqual([]);

    const opened = await apply(true, "first diff", hub);
    expect(opened.plan).toEqual({ action: "open", body: "first diff" });

    const updated = await apply(true, "second diff", hub);
    expect(updated.plan).toEqual({ action: "update", number: 4999, body: "second diff" });

    const closed = await apply(false, null, hub);
    expect(closed.plan).toEqual({ action: "close", number: 4999, comment: CLOSE_COMMENT });

    expect(calls).toEqual(["open:10", "update:4999:11", `close:4999:${CLOSE_COMMENT}`]);
  });

  test("githubHub skips pull requests with the same title and uses the issues REST API", async () => {
    const requests: { method: string; url: string; body?: unknown }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      requests.push({
        method,
        url,
        ...(typeof init?.body === "string" && { body: JSON.parse(init.body) }),
      });
      if (method === "GET") {
        return Response.json([
          { number: 10, title: ISSUE_TITLE, body: "pr body", pull_request: {} },
          { number: 42, title: ISSUE_TITLE, body: "old issue" },
        ]);
      }
      return Response.json({ number: 42 });
    };

    const hub = githubHub("tok", "IncarnaMind/IncarnaMind", fakeFetch);
    const existing = await hub.openIssue();
    expect(existing).toEqual({ number: 42, body: "old issue" });
    expect(plan(true, "new body", existing)).toEqual({
      action: "update",
      number: 42,
      body: "new body",
    });

    await hub.update(42, "new body");
    await hub.close(42, CLOSE_COMMENT);

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://api.github.com/repos/IncarnaMind/IncarnaMind/issues?state=open&per_page=100&page=1",
      "PATCH https://api.github.com/repos/IncarnaMind/IncarnaMind/issues/42",
      "POST https://api.github.com/repos/IncarnaMind/IncarnaMind/issues/42/comments",
      "PATCH https://api.github.com/repos/IncarnaMind/IncarnaMind/issues/42",
    ]);
  });
});
