import type { CDPSession, Page } from "@playwright/test";
import {
  buildLanguageMatchers,
  findLanguageFault,
  type InterfaceLanguage,
} from "./interfaceLanguageDetector";

export interface AxProperty {
  name: string;
  value?: { type?: string; value?: unknown };
}

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  properties?: AxProperty[];
  childIds?: string[];
  parentId?: string;
}

export interface A11yFault {
  kind:
    | "unnamed control"
    | "generic or icon control name"
    | "duplicate sibling control name"
    | "missing control state"
    | "untitled dialog"
    | "accessible name in the other language";
  where: string;
  text: string;
}

export interface FocusSnapshot {
  onBody: boolean;
  visible: boolean;
  inViewport: boolean;
  behindLayer: boolean;
  hasRing: boolean;
  inModal: boolean;
  topLayer: string | null;
  testId: string;
  role: string;
  tag: string;
  name: string;
  key: string;
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "slider",
  "spinbutton",
  "textbox",
  "searchbox",
  "treeitem",
]);

const CHECKABLE_ROLES = new Set([
  "switch",
  "checkbox",
  "menuitemcheckbox",
  "menuitemradio",
  "radio",
]);

const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/** Generic role words or icon names that fail to tell a screen-reader user what a control does. */
const GENERIC_OR_ICON_NAME =
  /^(?:button|tab|icon|svg|img|image|menu|checkbox|radio|switch|chevron|arrow|close-icon|menu-icon|more-icon|dots|ellipsis|x|×|✕|\+|-|·|\.{2,3}|…|⋯|⋮|按钮|图标)$/i;

/** Roles whose names are purely UI labels (not User Note/Document/Folder titles) for language checking. */
const CHROME_NAME_ROLES = new Set([
  "button",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "checkbox",
  "radio",
  "switch",
  "dialog",
  "alertdialog",
]);

const matchers = buildLanguageMatchers();
const cdpSessions = new WeakMap<Page, Promise<CDPSession>>();

function sessionFor(page: Page): Promise<CDPSession> {
  let existing = cdpSessions.get(page);
  if (!existing) {
    existing = page.context().newCDPSession(page);
    cdpSessions.set(page, existing);
    page.once("close", () => cdpSessions.delete(page));
  }
  return existing;
}

function propOf(node: AxNode, name: string): AxProperty | undefined {
  return node.properties?.find((prop) => prop.name === name);
}

/**
 * Pure Chromium AX-tree analyser shared by unit tests, `walkEngine.ts`, and E2E specs.
 * Inspects non-ignored AX nodes for missing/generic/duplicate sibling names, missing ARIA states,
 * untitled dialogs, and accessible names in the wrong interface language.
 */
export function analyzeAxTree(
  nodes: readonly AxNode[],
  language: InterfaceLanguage,
  options: { checkLanguage?: boolean } = {},
): A11yFault[] {
  const faults: A11yFault[] = [];
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const parentOf = new Map<string, string>();
  for (const node of nodes) {
    if (node.parentId) parentOf.set(node.nodeId, node.parentId);
    for (const childId of node.childIds ?? []) parentOf.set(childId, node.nodeId);
  }

  // Direct interactive children of a container (including ignored DOM containers) share one
  // parentId, so side-by-side duplicate controls are caught without merging controls from separate
  // repeated cards or conversation turns.
  const directInteractiveByParent = new Map<string, AxNode[]>();
  for (const node of nodes) {
    if (node.ignored) continue;
    const role = node.role?.value ?? "";
    const name = (node.name?.value ?? "").replace(/\s+/g, " ").trim();

    if (DIALOG_ROLES.has(role) && !name) {
      faults.push({
        kind: "untitled dialog",
        where: role,
        text: "Open dialog has no accessible title",
      });
    }

    if (
      name &&
      options.checkLanguage !== false &&
      CHROME_NAME_ROLES.has(role) &&
      !name.startsWith("The service said:") &&
      !name.startsWith("服务返回的原文：")
    ) {
      // Peek dialogs append the User's Document name ("Preview: …" / "预览：…"); check only the UI label.
      const checkedName =
        DIALOG_ROLES.has(role) && /^(?:Preview:|预览：)/.test(name)
          ? name.slice(0, name.search(/[:：]/) + 1)
          : name;
      const langFault = findLanguageFault(checkedName, language, matchers);
      if (langFault) {
        faults.push({
          kind: "accessible name in the other language",
          where: role,
          text: `${role} “${name.slice(0, 100)}” (${langFault.matched})`,
        });
      }
    }

    if (INTERACTIVE_ROLES.has(role)) {
      const parentId = parentOf.get(node.nodeId);
      if (parentId) {
        const list = directInteractiveByParent.get(parentId) ?? [];
        list.push(node);
        directInteractiveByParent.set(parentId, list);
      }
      if (!name) {
        faults.push({
          kind: "unnamed control",
          where: role,
          text: `${role} has no accessible name`,
        });
      } else if (
        GENERIC_OR_ICON_NAME.test(name) ||
        (role === "link" && /^(?:link|链接)$/i.test(name))
      ) {
        faults.push({
          kind: "generic or icon control name",
          where: role,
          text: `${role} is named “${name}”`,
        });
      }

      if (CHECKABLE_ROLES.has(role) && !propOf(node, "checked")) {
        faults.push({
          kind: "missing control state",
          where: `${role} “${name}”`,
          text: `${role} exposes no checked state`,
        });
      }
      if (role === "tab" && !propOf(node, "selected")) {
        faults.push({
          kind: "missing control state",
          where: `tab “${name}”`,
          text: "tab exposes no selected state",
        });
      }
    }
  }

  for (const [parentId, children] of directInteractiveByParent) {
    if (children.length < 2) continue;
    const parentRole = byId.get(parentId)?.role?.value || "container";
    const seen = new Map<string, number>();
    for (const child of children) {
      const cRole = child.role?.value ?? "";
      const cName = (child.name?.value ?? "").replace(/\s+/g, " ").trim();
      if (!cName) continue;
      if (
        cRole === "option" ||
        cRole === "treeitem" ||
        cRole === "tab" ||
        cRole === "link" ||
        cRole === "textbox" ||
        cRole === "searchbox" ||
        cRole === "menuitemradio" ||
        cRole === "menuitemcheckbox" ||
        // Per-sentence margin check marks and long document-quote buttons belong to distinct sentences.
        /^(?:Sentence check:|句子核对：)/.test(cName) ||
        cName.length > 60
      ) {
        continue;
      }
      const sig = `${cRole}:${cName}`;
      const count = (seen.get(sig) ?? 0) + 1;
      seen.set(sig, count);
      if (count === 2) {
        faults.push({
          kind: "duplicate sibling control name",
          where: `${parentRole} > ${cRole}`,
          text: `Two sibling ${cRole} controls share the name “${cName}”`,
        });
      }
    }
  }

  return faults;
}

/** Runs Chromium's real `Accessibility.getFullAXTree` and audits every exposed node. */
export async function auditAccessibilityTree(
  page: Page,
  options: { checkLanguage?: boolean } = {},
): Promise<A11yFault[]> {
  const language: InterfaceLanguage = await page.evaluate(() =>
    document.documentElement.lang === "zh-CN" ? "zh-CN" : "en",
  );
  const cdp = await sessionFor(page);
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: AxNode[] };
  return analyzeAxTree(nodes, language, options);
}

/** Inspects `document.activeElement` for visibility, viewport bounds, layer occlusion, and focus ring. */
export async function inspectFocus(page: Page): Promise<FocusSnapshot> {
  return page.evaluate(async () => {
    const active = document.activeElement as HTMLElement | null;
    const LAYERS =
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [popover]:popover-open';
    const seen = (el: Element) => {
      if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
      return getComputedStyle(el).display === "contents";
    };
    const layers = [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(
      (each) => seen(each) && !each.inert,
    );
    const modal = layers.findLast(
      (each) =>
        each.matches("dialog:modal") ||
        each.getAttribute("aria-modal") === "true" ||
        each.getAttribute("role") === "alertdialog",
    );
    const top = layers.at(-1) ?? null;
    const topLayer = top
      ? `${top.getAttribute("data-testid") ?? top.getAttribute("role") ?? top.tagName.toLowerCase()}`
      : null;

    if (!active || active === document.body || active === document.documentElement) {
      return {
        onBody: true,
        visible: false,
        inViewport: false,
        behindLayer: modal !== undefined,
        hasRing: false,
        inModal: modal !== undefined,
        topLayer,
        testId: "body",
        role: "document",
        tag: "body",
        name: "",
        key: "body",
      };
    }

    // Wait for short focus-ring CSS transitions (80ms) before reading computed outline/border.
    const askBox = active.closest('.note-ask-box, [data-testid="home-ask-box"]');
    const fading = [
      ...active.getAnimations({ subtree: true }),
      ...(askBox?.getAnimations() ?? []),
    ].filter((each) => each instanceof CSSTransition);
    if (fading.length > 0) {
      await Promise.race([
        Promise.all(fading.map((each) => each.finished.catch(() => undefined))),
        new Promise((resolve) => setTimeout(resolve, 150)),
      ]);
    }

    const labelWrap = active.matches("input.sr-only") ? active.closest("label") : null;
    const visualTarget = labelWrap ?? active;
    const rect = visualTarget.getBoundingClientRect();
    const visible =
      (visualTarget.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        getComputedStyle(visualTarget).display === "contents") &&
      rect.width > 0 &&
      rect.height > 0;
    const inViewport =
      visible &&
      rect.right > 0 &&
      rect.left < innerWidth &&
      rect.bottom > 0 &&
      rect.top < innerHeight;

    const behindLayer = modal !== undefined && !modal.contains(active);

    const hasOutline = (target: Element | null, minWidth: number) => {
      if (!target) return false;
      const style = getComputedStyle(target);
      if (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= minWidth) {
        return true;
      }
      if (
        style.boxShadow &&
        style.boxShadow !== "none" &&
        style.boxShadow.includes("0px 0px 0px")
      ) {
        return true;
      }
      return false;
    };

    const probe = document.createElement("span");
    probe.style.color = "var(--color-accent)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.style.color = "var(--color-rule-strong)";
    const ruleStrong = getComputedStyle(probe).color;
    probe.remove();

    const caret = active.isContentEditable || active.matches('[data-testid="palette-search"]');
    const field = active.matches("textarea, select, input:not([type=radio], [type=checkbox])");
    const fieldWrap = field ? active.parentElement : null;
    const hasAccentBox = (target: Element | null) => {
      if (!target) return false;
      const st = getComputedStyle(target);
      return (
        st.borderTopColor === accent ||
        (st.boxShadow !== "none" && st.boxShadow.includes(accent)) ||
        hasOutline(target, 1)
      );
    };
    const hasRing =
      caret ||
      hasOutline(active, field ? 1 : 1.5) ||
      (labelWrap !== null &&
        (hasOutline(labelWrap, 1) || getComputedStyle(labelWrap).borderTopColor === accent)) ||
      (active.matches(".row-main") && hasOutline(active.closest(".group"), 1.5)) ||
      (active.matches(".tab") && hasOutline(active.querySelector(".tab-inner"), 1.5)) ||
      (active.matches(".pane-divider") &&
        (getComputedStyle(active).backgroundColor === accent ||
          (active.matches(".pane-divider--gap") &&
            getComputedStyle(active).backgroundImage.includes(accent)))) ||
      (askBox !== null &&
        (hasAccentBox(askBox) || getComputedStyle(askBox).borderTopColor === ruleStrong)) ||
      (field && (getComputedStyle(active).borderTopColor === accent || hasAccentBox(fieldWrap)));

    const testId = active.closest("[data-testid]")?.getAttribute("data-testid") ?? "";
    const role = active.getAttribute("role") ?? active.tagName.toLowerCase();
    const name = (
      active.getAttribute("aria-label") ||
      active.getAttribute("title") ||
      (active.textContent ?? "").trim()
    )
      .replace(/\s+/g, " ")
      .slice(0, 60);
    const key = `${active.tagName.toLowerCase()}[${testId}][${role}]:${name}`;

    return {
      onBody: false,
      visible,
      inViewport,
      behindLayer,
      hasRing,
      inModal: modal !== undefined,
      topLayer,
      testId,
      role,
      tag: active.tagName.toLowerCase(),
      name,
      key,
    };
  });
}
