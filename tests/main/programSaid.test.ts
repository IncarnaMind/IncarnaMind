import { describe, expect, test } from "vitest";
import { claudeEndedOf, claudeFailureOf, failedWordsOf } from "../../src/main/claudeFailures";
import { acpFailedWith, programSaid } from "../../src/main/programSaid";

const HOME = "/Users/Ana Mendes";
const said = (words: unknown) => programSaid(words, HOME);

describe("what a program said of its failure, for the screen (#4995)", () => {
  test("a plain sentence is kept as it is, its first line alone", () => {
    expect(said("The model is overloaded. Try again soon.")).toBe(
      "The model is overloaded. Try again soon.",
    );
    expect(said("The request was turned down.\n    at run (cli.js:1:2)")).toBe(
      "The request was turned down.",
    );
    expect(said("\u001b[31mThe request\u0007 was\u200b turned down.\u001b[0m")).toBe(
      "The request was turned down.",
    );
  });

  // protects=an email address, a path in the User's home folder, spaces and quotes included, and anything shaped like a key never reach the card; fails_when=one of them is shown whole or in part
  test.each([
    ["Account ana.mendes@example.org has no access to this model.", /ana|example/],
    ["Couldn't read /Users/Ana Mendes/Papers/plan.md for this request.", /Ana|Mendes|Papers|plan/],
    ['Couldn\'t read "/Users/bo/My Papers/tide plan.md" for this request.', /bo|Papers|tide/],
    ["Couldn't read “/Users/bo/My Papers/tide plan.md” for this request.", /bo|Papers|tide/],
    ["Couldn't read ‘/Users/bo/My Papers/tide plan.md’ for this request.", /bo|Papers|tide/],
    ["Couldn't read /Users/bo/My Papers/plan.md for this request.", /bo|Papers|plan/],
    ["Couldn't read /Users/Ana Mendes/My Papers/plan.md for this request.", /Ana|Papers|plan/],
    ["Couldn't read C:\\Users\\bo\\config.json for this request.", /bo|config/],
    ["Couldn't read ~/.codex/auth.json for this request.", /codex|auth/],
    ["Incorrect key provided: sk-proj-ab12****wxyz for this request.", /sk-|ab12|wxyz/],
    ["Incorrect key provided: 9f8a7b6c5d4e3f2a1b0c9d8e for this request.", /9f8a|9d8e/],
    ["Rejected Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl today.", /eyJ|c2ln/],
  ])("leaves out what it may quote of the User's: %s", (words, never) => {
    const shown = said(words);
    expect(shown).not.toBeNull();
    expect(shown).not.toMatch(never);
  });

  test("a line too long to be a sentence is left out, and quickly", () => {
    const at = performance.now();
    expect(said(`The answer stopped: ${"/".repeat(200_000)}a`)).toBeNull();
    expect(performance.now() - at).toBeLessThan(500);
  });

  test("is one line of at most 200 characters, and nothing when little is left", () => {
    expect(said(`The answer stopped. ${"word ".repeat(80)}`)?.length).toBeLessThanOrEqual(200);
    for (const words of ["", "   ", "Error 500", "/Users/Ana Mendes/x", "ana@example.org", 7, null])
      expect(said(words)).toBeNull();
  });

  test("only a failure with no words of ours carries the program's", () => {
    const error = { code: -32000, message: "The tide gauge is closed today." };
    expect(acpFailedWith("service", error)).toEqual({
      reason: "service",
      said: "The tide gauge is closed today.",
    });
    expect(acpFailedWith("signed-out", error)).toEqual({ reason: "signed-out" });
    // The reply already ends with it, as Goose sends its error as the AI's words first (#5179).
    expect(
      acpFailedWith("service", error, "Looking.\n\nThe tide gauge is closed today.\n"),
    ).toEqual({
      reason: "service",
    });
    expect(acpFailedWith("service", error, "Looking.")).toMatchObject({ said: error.message });
  });
});

describe("Claude Code's own name for a failure (#4995)", () => {
  const words =
    "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access";

  // protects=a plan its organisation switched off is told by Claude Code's own code, on its message or its result, as 2.1.348 writes both; fails_when=it reads as signed out, or as a failure with no reason
  test("a plan switched off by the organization is known by its code", () => {
    expect(claudeFailureOf("oauth_org_not_allowed")).toBe("org-plan-off");
    expect(
      claudeEndedOf({
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: 403,
        api_error_code: "oauth_not_allowed_for_organization",
        api_error_type: "permission_error",
        result: words,
      }),
    ).toBe("org-plan-off");
    expect(claudeEndedOf({ is_error: true, terminal_reason: "api_error", result: words })).toBe(
      null,
    );
  });

  test("the model's own words are never the program's", () => {
    const parts = [{ type: "text", text: words }];
    expect(failedWordsOf({ error: "server_error" }, parts)).toBe(words);
    expect(failedWordsOf({}, parts)).toBeNull();
  });
});
