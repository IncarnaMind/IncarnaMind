import { describe, expect, it } from "vitest";
import {
  extractReasoningHeading,
  sanitizeReasoningHeading,
} from "../../src/shared/reasoningHeading";

describe("reasoningHeading", () => {
  // protects=only short plain reasoning headings pass sanitization, and internal ids, paragraph names, tool names, citation tokens and paths never reach the working line (#3918); fails_when=a clean heading is dropped or an internal token passes through
  it("keeps plain English and Chinese headings and rejects internal tokens", () => {
    expect(sanitizeReasoningHeading("  Comparing   harbour reports  ")).toBe(
      "Comparing harbour reports",
    );
    expect(sanitizeReasoningHeading("整理十份港口报告")).toBe("整理十份港口报告");
    expect(sanitizeReasoningHeading("Comparing\u202E harbour\x07 reports")).toBe(
      "Comparing harbour reports",
    );
    expect(sanitizeReasoningHeading("A".repeat(150)).length).toBe(120);

    for (const leaked of [
      "Listing minds and checking ¶35 against version 1zjm9i7qh1k",
      "Calling read_mind to inspect the note",
      "Calling propose_changes now",
      "Using ToolSearch for incarnamind_note",
      "Checking incarnamind_note for reports",
      "Checking incarnamind-note for reports",
      "Reading mindId 12345678-1234-1234-1234-1234567890ab",
      "Using folderId abc123",
      "Checking ~/Documents/secret.md",
      "Opening /Users/dana/report.md",
      "Adding [cite:abc] to the note",
      "mcp__incarnamind_note__read_passages",
    ]) {
      expect(sanitizeReasoningHeading(leaked), leaked).toBe("");
    }
  });

  // protects=Codex reasoning summaries show only the latest completed bold heading and never flash partial headings or body prose; fails_when=unclosed bold text, raw reasoning body, or an older heading is returned
  it("extracts only the latest completed clean bold heading", () => {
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
    expect(extractReasoningHeading("**Calling read_mind on ¶35**\n\nDetails.")).toBeNull();
  });
});
