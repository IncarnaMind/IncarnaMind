import { describe, expect, it } from "vitest";
import { REGISTERED_SERVER_NAMES } from "../../src/core/agents/clientDefinitions";
import { AGENT_TOOLS } from "../../src/core/api";
import { RESERVED_TOOL_NAMES } from "../../src/core/tools/index";
import {
  extractReasoningHeading,
  sanitizeReasoningHeading,
} from "../../src/shared/reasoningHeading";

describe("reasoningHeading", () => {
  // protects=only short plain reasoning headings pass sanitization, and paths, registered Tool/server names, Citation handles, and internal ids never reach the working line (#3918); fails_when=a clean heading is dropped or any path, tool, server, handle, or id passes through
  it("keeps plain English and Chinese headings and rejects paths, tools, servers, handles, and ids", () => {
    expect(sanitizeReasoningHeading("  Comparing   harbour reports  ")).toBe(
      "Comparing harbour reports",
    );
    expect(sanitizeReasoningHeading("整理十份港口报告")).toBe("整理十份港口报告");
    expect(sanitizeReasoningHeading("Comparing\u202E harbour\x07 reports")).toBe(
      "Comparing harbour reports",
    );
    expect(sanitizeReasoningHeading("Searching harbour reports for Q1 and Q2 figures")).toBe(
      "Searching harbour reports for Q1 and Q2 figures",
    );
    expect(sanitizeReasoningHeading("Citing key figures from audit findings (v1.2)")).toBe(
      "Citing key figures from audit findings (v1.2)",
    );
    expect(sanitizeReasoningHeading("Option A: comparing harbour figures")).toBe(
      "Option A: comparing harbour figures",
    );
    expect(sanitizeReasoningHeading("Checking 2.5kg cargo weights")).toBe(
      "Checking 2.5kg cargo weights",
    );
    expect(sanitizeReasoningHeading("Refining search terms")).toBe("Refining search terms");
    expect(sanitizeReasoningHeading("Planning the search")).toBe("Planning the search");
    expect(sanitizeReasoningHeading("Deciding what to ask")).toBe("Deciding what to ask");
    expect(sanitizeReasoningHeading("Reviewing IncarnaMind notes")).toBe(
      "Reviewing IncarnaMind notes",
    );
    expect(sanitizeReasoningHeading("A".repeat(150)).length).toBe(120);
    const withEmoji = `${"A".repeat(119)}🔍B`;
    const truncated = sanitizeReasoningHeading(withEmoji);
    expect(Array.from(truncated).length).toBe(120);
    expect(truncated).toBe(`${"A".repeat(119)}…`);
    const fitsByCodePoints = `${"A".repeat(118)}🔍B`;
    expect(sanitizeReasoningHeading(fitsByCodePoints)).toBe(fitsByCodePoints);
    const allEmoji = sanitizeReasoningHeading("🔍".repeat(125));
    expect(Array.from(allEmoji).length).toBe(120);
    expect(/[\uD800-\uDFFF]/.test(allEmoji.replace(/\p{Extended_Pictographic}/gu, ""))).toBe(false);

    for (const leaked of [
      "Calling search on /workspace/private.pdf",
      "Using incarnamind",
      "Connecting to IncarnaMind server",
      "Checking IncarnaMind MCP",
      "Handle S=423",
      "Checking /workspace/private.pdf",
      "Opening ~/Documents/secret.md",
      "Opening /Users/dana/report.md",
      "Inspecting workspace/notes",
      "Reading 目录/报告",
      "Reading ./draft",
      "Reading ../summary",
      "Reading folder\\draft",
      "Opening C:\\Users\\dana\\report",
      "Opening D:/reports/audit",
      "Checking C:notes",
      "Checking private.pdf",
      "Opening v1.summary.docx",
      "阅读季度报告.pdf",
      "Reading 季度报告.docx",
      "Reading 报告.md now",
      "Reading SKILL.md",
      "Checking report.docx",
      "Listing minds and checking ¶35 against version 1zjm9i7qh1k",
      "Using ToolSearch for incarnamind_note",
      "Reading mindId 12345678-1234-1234-1234-1234567890ab",
      "Using folderId abc123",
      "Adding [cite:abc] to the note",
      "Checking [:12.3ab]",
      "Checking 12.3ab",
      "Checking cite:k7m2p9.3",
      "Checking k7m2p9.3",
      "Checking bcdfgh.12",
      "Checking S:423",
      "Checking P=12",
      "Reading doc_8f3a2b1c",
      "Checking 1zjm9i7qh1k",
      "Checking a1b2c3d4",
      "mcp__incarnamind_note__read_passages",
    ]) {
      expect(sanitizeReasoningHeading(leaked), leaked).toBe("");
    }

    for (const tool of [...new Set([...AGENT_TOOLS, ...RESERVED_TOOL_NAMES])]) {
      expect(sanitizeReasoningHeading(`Calling ${tool} now`), tool).toBe("");
    }
    for (const server of REGISTERED_SERVER_NAMES) {
      expect(sanitizeReasoningHeading(`Using ${server}`), server).toBe("");
    }
  });

  // protects=Codex reasoning summaries show only the latest completed bold heading, never flash partial headings or body prose, and reset to empty (neutral Thinking) when a newer completed heading is rejected instead of keeping an older heading; fails_when=unclosed bold text leaks or a rejected newer heading keeps showing the earlier heading
  it("extracts only the latest completed heading and resets to empty when a newer heading is rejected", () => {
    expect(extractReasoningHeading("**Comparing harb")).toBeNull();
    expect(extractReasoningHeading("Plain reasoning without a bold heading.")).toBeNull();
    expect(
      extractReasoningHeading(
        "**Comparing harbour reports**\n\nChecking figures across the reports.",
      ),
    ).toBe("Comparing harbour reports");
    expect(
      extractReasoningHeading(
        "**Comparing harbour reports**\n\nChecking figures.\n\n**Writing the summary**\n\nDrafting the note.",
      ),
    ).toBe("Writing the summary");
    expect(
      extractReasoningHeading(
        "**Comparing harbour reports**\n\nChecking figures.\n\n**Writing the sum",
      ),
    ).toBe("Comparing harbour reports");
    expect(extractReasoningHeading("**Calling read_mind on ¶35**\n\nDetails.")).toBe("");
    expect(
      extractReasoningHeading(
        "**Comparing harbour reports**\n\nChecking figures.\n\n**Calling search on /workspace/private.pdf**\n\nDetails.",
      ),
    ).toBe("");
    expect(
      extractReasoningHeading(
        "**Comparing harbour reports**\n\nChecking figures.\n\n**Handle S=423**\n\nDetails.",
      ),
    ).toBe("");
  });
});
