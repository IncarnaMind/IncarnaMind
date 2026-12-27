import { useEffect } from "react";
import { create } from "zustand";
import type { ClaudeCodeInstallAvailability, ClaudeCodeInstallState } from "../../core/api";
import { core } from "./core";
import { logCaught } from "./errorLog";
import { useAppStore } from "./store";

interface Store {
  availability: ClaudeCodeInstallAvailability | null;
  state: ClaudeCodeInstallState;
  loaded: boolean;
  starting: boolean;
}

const useStore = create<Store>(() => ({
  availability: null,
  state: { kind: "idle" },
  loaded: false,
  starting: false,
}));

let subscribed = false;
let stateEventSeq = 0;
let availabilityRequest = 0;
let stateChangedAt = 0;

const UNAVAILABLE: ClaudeCodeInstallAvailability = {
  supported: false,
  installed: false,
  updatable: false,
  cliAgentPresent: false,
  directory: "",
};

function settleUnavailableIfPending(): void {
  useStore.setState((current) =>
    current.availability === null ? { availability: UNAVAILABLE } : current,
  );
}

function isInstallState(value: unknown): value is ClaudeCodeInstallState {
  return value !== null && typeof value === "object" && "kind" in value;
}

function applyStateFromCall(seenBefore: number, next: unknown): void {
  // Core emits `claudeCodeInstall.changed` synchronously on every transition; an invoke reply can
  // resolve after a faster subsequent event (such as an immediate network failure) has already
  // arrived on the event channel (#1741).
  if (stateEventSeq !== seenBefore) return;
  if (isInstallState(next)) {
    stateChangedAt = Date.now();
    useStore.setState({ state: next, loaded: true });
  }
}

/** When the install or its sign-in last moved, in this window's time; 0 before it did. */
export const claudeCodeSignInSince = (): number => stateChangedAt;

function refreshAvailability(): void {
  const request = ++availabilityRequest;
  if (typeof core.getClaudeCodeInstallAvailability !== "function") {
    settleUnavailableIfPending();
    return;
  }
  core.getClaudeCodeInstallAvailability().then(
    (availability) => {
      if (request !== availabilityRequest) return;
      if (availability && typeof availability === "object") useStore.setState({ availability });
      else settleUnavailableIfPending();
    },
    (error: unknown) => {
      logCaught(error);
      if (request !== availabilityRequest) return;
      settleUnavailableIfPending();
    },
  );
}

function ensureLoaded(): void {
  if (!subscribed) {
    subscribed = true;
    core.on("claudeCodeInstall.changed", (next) => {
      if (!isInstallState(next)) return;
      stateEventSeq += 1;
      stateChangedAt = Date.now();
      useStore.setState({ state: next, loaded: true });
      if (next.kind === "awaiting-sign-in" || next.kind === "signed-in" || next.kind === "idle") {
        refreshAvailability();
      }
    });
    core.on("agents.changed", () => {
      refreshAvailability();
    });
    // Installed outside IncarnaMind meanwhile: noticed as the User comes back.
    window.addEventListener("focus", refreshAvailability);
  }
  const { loaded, availability } = useStore.getState();
  if (!loaded) {
    const seenBefore = stateEventSeq;
    core.getClaudeCodeInstallState().then(
      (state) => {
        // How it stood already isn't a change: a sign-in that ended before says nothing now.
        if (useStore.getState().loaded || stateEventSeq !== seenBefore) return;
        if (isInstallState(state)) useStore.setState({ state, loaded: true });
      },
      () => undefined,
    );
  }
  if (availability === null) refreshAvailability();
}

export function useClaudeCodeInstallAvailability(): ClaudeCodeInstallAvailability | null {
  useEffect(ensureLoaded, []);
  return useStore((s) => s.availability);
}

/** Whether the one-press Claude Code offer is currently available (for ⌘K filtering). */
export function claudeCodeInstallOfferedNow(): boolean {
  const { availability } = useStore.getState();
  return availability?.supported === true && !availability.cliAgentPresent;
}

export function useClaudeCodeInstallState(): ClaudeCodeInstallState {
  useEffect(ensureLoaded, []);
  return useStore((s) => s.state);
}

export function useClaudeCodeInstallStarting(): boolean {
  return useStore((s) => s.starting);
}

export function refreshClaudeCodeInstallAvailability(): void {
  refreshAvailability();
}

export async function startClaudeCodeInstall(options?: { update: true }): Promise<void> {
  if (useStore.getState().starting) return;
  useStore.setState({ starting: true });
  ensureLoaded();
  const seenBefore = stateEventSeq;
  try {
    const next = await core.installClaudeCode(options);
    applyStateFromCall(seenBefore, next);
  } catch (error: unknown) {
    useAppStore.getState().reportError(error);
  } finally {
    useStore.setState({ starting: false });
  }
}

/** Moves focus to the Claude Code row in Settings › AI › Your AI in any install state. */
export function focusClaudeCodeInstallOffer(): void {
  const row = document.querySelector<HTMLElement>('[data-testid^="claude-code-install-"]');
  row?.scrollIntoView({ behavior: "smooth", block: "center" });
  const button =
    row?.querySelector<HTMLButtonElement>('[data-testid="install-claude-code"]') ??
    row?.querySelector<HTMLButtonElement>("button");
  button?.focus({ preventScroll: true });
}

export async function openClaudeCodeSignIn(): Promise<void> {
  ensureLoaded();
  const seenBefore = stateEventSeq;
  try {
    const next = await core.openClaudeCodeSignIn();
    applyStateFromCall(seenBefore, next);
  } catch (error: unknown) {
    useAppStore.getState().reportError(error);
  }
}

export async function checkClaudeCodeAuth(): Promise<void> {
  ensureLoaded();
  const seenBefore = stateEventSeq;
  try {
    const next = await core.checkClaudeCodeAuth();
    applyStateFromCall(seenBefore, next);
  } catch (error: unknown) {
    useAppStore.getState().reportError(error);
  }
}

export async function cancelClaudeCodeInstall(): Promise<void> {
  ensureLoaded();
  const seenBefore = stateEventSeq;
  try {
    const next = await core.cancelClaudeCodeInstall();
    applyStateFromCall(seenBefore, next);
    refreshAvailability();
  } catch (error: unknown) {
    useAppStore.getState().reportError(error);
  }
}

export async function resetClaudeCodeInstall(): Promise<void> {
  ensureLoaded();
  const seenBefore = stateEventSeq;
  try {
    const next = await core.resetClaudeCodeInstall();
    applyStateFromCall(seenBefore, next);
    refreshAvailability();
  } catch (error: unknown) {
    useAppStore.getState().reportError(error);
  }
}

/**
 * Starts one-press Claude Code installation from an empty-state entry point (where the one-line
 * disclosure sits right under the button) and opens Settings › AI so progress, browser sign-in
 * and the Connect confirmation appear in full view (#3638).
 */
export function installClaudeCodeFromEntry(): void {
  useAppStore.getState().openSettings("ai");
  void startClaudeCodeInstall();
}
