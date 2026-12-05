import { describe, expect, it, vi } from "vitest";
import { applyNoFocusPolicy, isNoFocusTest } from "../../src/main/testFocus";

describe("testFocus", () => {
  it("recognises INCARNAMIND_TEST_NO_FOCUS=1 only", () => {
    expect(isNoFocusTest({})).toBe(false);
    expect(isNoFocusTest({ INCARNAMIND_TEST_NO_FOCUS: "0" })).toBe(false);
    expect(isNoFocusTest({ INCARNAMIND_TEST_NO_FOCUS: "true" })).toBe(false);
    expect(isNoFocusTest({ INCARNAMIND_TEST_NO_FOCUS: "1" })).toBe(true);
  });

  it("sets macOS activation policy to accessory when enabled", () => {
    const setActivationPolicy = vi.fn();
    const hide = vi.fn();
    applyNoFocusPolicy({ setActivationPolicy, dock: { hide } }, true, "darwin");
    expect(setActivationPolicy).toHaveBeenCalledWith("accessory");
    expect(hide).not.toHaveBeenCalled();
  });

  it("falls back to dock.hide on macOS when setActivationPolicy is absent", () => {
    const hide = vi.fn();
    applyNoFocusPolicy({ dock: { hide } }, true, "darwin");
    expect(hide).toHaveBeenCalledOnce();
  });

  it("does nothing when disabled or off macOS", () => {
    const setActivationPolicy = vi.fn();
    const hide = vi.fn();
    applyNoFocusPolicy({ setActivationPolicy, dock: { hide } }, false, "darwin");
    applyNoFocusPolicy({ setActivationPolicy, dock: { hide } }, true, "linux");
    applyNoFocusPolicy({ setActivationPolicy, dock: { hide } }, true, "win32");
    expect(setActivationPolicy).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });
});
