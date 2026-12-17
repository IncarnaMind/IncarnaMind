import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Switch } from "../../src/renderer/src/components/Switch";
import { stubEditorDom } from "../helpers/editorDom";

afterEach(() => vi.unstubAllGlobals());

test("a switch keeps its label, checked and disabled states, and reports a press", async () => {
  stubEditorDom();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const changed = vi.fn();
  const render = (checked: boolean, disabled = false) =>
    createElement(
      "label",
      { htmlFor: "setting" },
      "Keep this setting",
      createElement(Switch, { id: "setting", checked, disabled, onChange: changed }),
    );
  try {
    await act(async () => root.render(render(true)));
    const input = host.querySelector<HTMLInputElement>('input[role="switch"]');
    if (!input) throw new Error("Missing switch");
    expect(host.querySelector('label[for="setting"]')?.textContent).toBe("Keep this setting");
    expect(input.checked).toBe(true);
    expect(input.getAttribute("aria-checked")).toBe("true");
    expect(input.className).toBe("switch");
    await act(async () => root.render(render(false, true)));
    expect(input.disabled).toBe(true);
    expect(input.getAttribute("aria-checked")).toBe("false");
    await act(async () => root.render(render(false)));
    expect(input.disabled).toBe(false);
    input.checked = true;
    await act(async () => input.dispatchEvent(new window.Event("click", { bubbles: true })));
    expect(changed).toHaveBeenCalledWith(true);
    const space = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(space, "key", { value: " " });
    input.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
