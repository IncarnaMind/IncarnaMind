/**
 * Test-only launch switch (`INCARNAMIND_TEST_NO_FOCUS=1`): keeps local test
 * windows from activating the app or taking focus from the User's active window.
 */
export function isNoFocusTest(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.INCARNAMIND_TEST_NO_FOCUS === "1";
}

export interface ActivationPolicyApp {
  setActivationPolicy?(policy: "regular" | "accessory" | "prohibited"): void;
  dock?: { hide(): void };
}

/** Sets macOS activation policy to accessory so a test launch never takes frontmost focus. */
export function applyNoFocusPolicy(
  electronApp: ActivationPolicyApp,
  noFocus: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!noFocus || platform !== "darwin") return;
  if (typeof electronApp.setActivationPolicy === "function") {
    electronApp.setActivationPolicy("accessory");
  } else {
    electronApp.dock?.hide();
  }
}
