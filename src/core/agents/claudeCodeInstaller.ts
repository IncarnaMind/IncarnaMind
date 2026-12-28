import type { ClaudeCodeInstallState } from "../api";

export type ClaudeCodeAdapterInstallResult =
  | { kind: "installed"; binaryPath: string }
  | { kind: "already-installed"; binaryPath: string }
  | { kind: "cancelled" }
  | {
      kind: "failed";
      reason: "network" | "checksum" | "unsupported" | "git-bash" | "root" | "failed";
      detail?: string;
    };

export type ClaudeCodeSignInResult =
  | { kind: "signed-in" }
  | { kind: "no-plan" }
  | { kind: "git-bash" }
  | { kind: "cancelled" }
  | { kind: "failed"; detail?: string };

export type ClaudeCodeAuthCheck =
  | { kind: "signed-in" }
  | { kind: "signed-out" }
  | { kind: "no-plan" }
  | { kind: "git-bash" }
  | { kind: "missing" }
  | { kind: "unknown" };

/**
 * Host capability that installs Anthropic's official Claude Code binary into the User's folder
 * and launches Anthropic's own browser sign-in without ever seeing credentials (#3638).
 */
export interface ClaudeCodeInstaller {
  /** Display folder where Anthropic's installer places the launcher (`~/.local/bin`, `%USERPROFILE%\.local\bin`). */
  readonly installDirectoryDisplay: string;
  /** True when the app itself runs as root on POSIX, where Anthropic's user-space installer refuses to run. */
  isRoot?(): boolean;
  /** Returns the existing `claude` executable path if already installed, without starting it. */
  findBinary(): Promise<string | null>;
  /** Whether the copy found is one Anthropic's installer put there, which it may replace. */
  updatable?(): Promise<boolean>;
  /**
   * Downloads and runs Anthropic's unmodified installer over HTTPS with no admin elevation.
   * Aborting `signal` kills the installer process tree and cleans up partial downloads. `update`
   * runs it over a copy it put there before; without it a copy already here is left alone.
   */
  install(options: {
    signal: AbortSignal;
    update?: boolean;
    onStage?(stage: "downloading" | "installing"): void;
  }): Promise<ClaudeCodeAdapterInstallResult>;
  /** Launches `claude auth login` so the User signs in directly with Anthropic in their browser. */
  startSignIn(options: { signal: AbortSignal }): Promise<ClaudeCodeSignInResult>;
  /** Checks whether Claude Code is signed in (`claude auth status --json`) without reading secrets. */
  checkAuth(): Promise<ClaudeCodeAuthCheck>;
}

/** Terminal install state for a settled `checkAuth()` result, or null when still signed out/unknown. */
export function settledAuthState(auth: ClaudeCodeAuthCheck): ClaudeCodeInstallState | null {
  if (auth.kind === "signed-in") return { kind: "signed-in" };
  if (auth.kind === "no-plan") return { kind: "no-plan" };
  if (auth.kind === "git-bash") return { kind: "failed", reason: "git-bash" };
  return null;
}
