import { describe, expect, test } from "vitest";
import { type AxNode, analyzeAxTree } from "../../e2e/a11yAudit";

describe("Chromium AX-tree accessibility audit", () => {
  test("passes a clean accessible tree in English and Simplified Chinese", () => {
    const enNodes: AxNode[] = [
      {
        nodeId: "root",
        role: { value: "RootWebArea" },
        childIds: ["dlg"],
      },
      {
        nodeId: "dlg",
        role: { value: "dialog" },
        name: { value: "Settings" },
        childIds: ["b1", "b2", "sw", "tab1"],
      },
      {
        nodeId: "b1",
        role: { value: "button" },
        name: { value: "Close settings" },
      },
      {
        nodeId: "b2",
        role: { value: "button" },
        name: { value: "Save changes" },
      },
      {
        nodeId: "sw",
        role: { value: "switch" },
        name: { value: "Keep everything on this computer" },
        properties: [{ name: "checked", value: { type: "tristate", value: "false" } }],
      },
      {
        nodeId: "tab1",
        role: { value: "tab" },
        name: { value: "General" },
        properties: [{ name: "selected", value: { type: "boolean", value: true } }],
      },
    ];
    expect(analyzeAxTree(enNodes, "en")).toEqual([]);

    const zhNodes: AxNode[] = [
      {
        nodeId: "root",
        role: { value: "RootWebArea" },
        childIds: ["b1"],
      },
      {
        nodeId: "b1",
        role: { value: "button" },
        name: { value: "关闭设置" },
      },
    ];
    expect(analyzeAxTree(zhNodes, "zh-CN")).toEqual([]);
  });

  test("catches unnamed, generic/icon, duplicate sibling, missing state, untitled dialog, and foreign names", () => {
    const bad: AxNode[] = [
      {
        nodeId: "root",
        role: { value: "RootWebArea" },
        childIds: ["dlg"],
      },
      {
        nodeId: "dlg",
        role: { value: "dialog" },
        name: { value: "" },
        childIds: ["unnamed", "icon", "dup1", "dup2", "sw", "foreign"],
      },
      { nodeId: "unnamed", role: { value: "button" }, name: { value: "" } },
      { nodeId: "icon", role: { value: "button" }, name: { value: "×" } },
      { nodeId: "dup1", role: { value: "button" }, name: { value: "更多" } },
      { nodeId: "dup2", role: { value: "button" }, name: { value: "更多" } },
      { nodeId: "sw", role: { value: "switch" }, name: { value: "保留所有内容" } },
      { nodeId: "foreign", role: { value: "button" }, name: { value: "Open in default app" } },
    ];
    const kinds = analyzeAxTree(bad, "zh-CN").map((fault) => fault.kind);
    expect(kinds).toContain("untitled dialog");
    expect(kinds).toContain("unnamed control");
    expect(kinds).toContain("generic or icon control name");
    expect(kinds).toContain("duplicate sibling control name");
    expect(kinds).toContain("missing control state");
    expect(kinds).toContain("accessible name in the other language");
  });

  test("does not flag repeated action buttons inside separate cards", () => {
    const cards: AxNode[] = [
      { nodeId: "root", role: { value: "RootWebArea" }, childIds: ["turn1", "turn2"] },
      { nodeId: "turn1", ignored: true, role: { value: "generic" }, childIds: ["copy1"] },
      { nodeId: "turn2", ignored: true, role: { value: "generic" }, childIds: ["copy2"] },
      { nodeId: "copy1", role: { value: "button" }, name: { value: "Copy" } },
      { nodeId: "copy2", role: { value: "button" }, name: { value: "Copy" } },
    ];
    expect(analyzeAxTree(cards, "en")).toEqual([]);
  });

  test("allows Link formatting menuitemcheckbox while flagging generic link role named Link", () => {
    const ok: AxNode[] = [
      {
        nodeId: "item",
        role: { value: "menuitemcheckbox" },
        name: { value: "Link" },
        properties: [{ name: "checked", value: { type: "tristate", value: "false" } }],
      },
    ];
    expect(analyzeAxTree(ok, "en")).toEqual([]);

    const bad: AxNode[] = [{ nodeId: "a", role: { value: "link" }, name: { value: "Link" } }];
    expect(analyzeAxTree(bad, "en").map((fault) => fault.kind)).toEqual([
      "generic or icon control name",
    ]);
  });

  test("checks dialog titles for wrong interface language", () => {
    const foreignDialog: AxNode[] = [
      {
        nodeId: "dlg",
        role: { value: "dialog" },
        name: { value: "Open in default app" },
      },
    ];
    expect(analyzeAxTree(foreignDialog, "zh-CN").map((fault) => fault.kind)).toEqual([
      "accessible name in the other language",
    ]);
  });
});
