import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONVERSATION_FILES_OMITTED_TOOLS } from "../../src/core/agents/conversationFilesPrompt";

const ROOT = process.cwd();

function runProfile(args: string[], tempHome: string, tempTmp: string) {
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--import",
        "./eval/ownAiLive/tsLoader.mjs",
        "eval/ownAiLive/profile.ts",
        ...args,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, HOME: tempHome, TMPDIR: tempTmp },
        timeout: 120_000,
      },
    );
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { stdout: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
  }
}

describe("live profile harness --conversation-files (#4392)", () => {
  it("runs summary and question dry-run in EN and ZH with --conversation-files and zero withheld Tool calls", () => {
    const scratch = mkdtempSync(join(tmpdir(), "im-conv-files-profile-"));
    const tempHome = join(scratch, "home");
    const tempTmp = join(scratch, "tmp");
    mkdirSync(tempHome, { recursive: true });
    mkdirSync(tempTmp, { recursive: true });
    const outPath = join(scratch, "report.md");
    const outJson = join(scratch, "report.json");
    try {
      const res = runProfile(
        [
          "--program",
          "claude-code",
          "--dry-run",
          "--shapes",
          "summary,question",
          "--langs",
          "en,zh",
          "--conversation-files",
          "--data-dir",
          scratch,
          "--out",
          outPath,
        ],
        tempHome,
        tempTmp,
      );
      expect(res.status, res.stdout).toBe(0);
      const report = JSON.parse(readFileSync(outJson, "utf8")) as {
        profiles: {
          mode: string;
          shape: string;
          lang: string;
          noteSummary: "yes" | "no" | "—";
          errors: string[];
          stretches: { label: string; detail?: string }[];
        }[];
      };
      const noteProfiles = report.profiles.filter((p) => p.mode === "note");
      expect(noteProfiles.length).toBeGreaterThanOrEqual(4);
      for (const row of noteProfiles) {
        expect(row.errors, `${row.shape}/${row.lang}`).toEqual([]);
        if (row.shape === "summary") {
          expect(row.noteSummary, `${row.shape}/${row.lang}`).toBe("yes");
        }
        const stretchText = row.stretches.map((s) => `${s.label} ${s.detail ?? ""}`).join("\n");
        for (const withheld of CONVERSATION_FILES_OMITTED_TOOLS) {
          expect(
            stretchText,
            `${row.shape}/${row.lang} called withheld tool ${withheld}`,
          ).not.toMatch(new RegExp(`\\b${withheld}\\b`));
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
