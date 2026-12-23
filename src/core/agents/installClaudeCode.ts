import type { Logger } from "../adapters";
import type {
  AgentClient,
  ClaudeCodeInstallAvailability,
  ClaudeCodeInstallState,
  ExternalService,
} from "../api";
import type { Consent } from "../consent";
import type { ClaudeCodeInstaller } from "./claudeCodeInstaller";

const INSTALLER_SERVICE: ExternalService = {
  id: "anthropic-claude-code-installer",
  name: "Anthropic (claude.ai)",
};

const INSTALL_FLOW_SENDS = ["installer-request"] as const;

/** Clients whose presence means the User already has a command-line AI on this computer. */
const CLI_CLIENT_IDS = new Set(["claude-code", "opencode"]);

export interface ClaudeCodeInstallControllerOptions {
  installer: ClaudeCodeInstaller | undefined;
  consent: Consent;
  localOnly(): boolean;
  clients(): Promise<AgentClient[]> | AgentClient[];
  onChanged(state: ClaudeCodeInstallState): void;
  onClientsChanged(): void;
  lifetime: AbortSignal;
  log: Logger;
}

/**
 * Coordinates one-press installation of Anthropic's official Claude Code binary and the handoff
 * to Anthropic's own browser sign-in (#3638). Never runs in the background without an explicit
 * User press, records consent via `consent.ts` (ADR-0022), leaves an already-installed `claude`
 * untouched, honours Local mode on every path, and never handles or stores credentials.
 */
export function createClaudeCodeInstallController(options: ClaudeCodeInstallControllerOptions) {
  const { installer, consent, log } = options;

  if (installer) {
    consent.registry.register({
      id: "agent-install",
      sends: INSTALL_FLOW_SENDS,
      services: async () => [],
    });
  }

  let state: ClaudeCodeInstallState = { kind: "idle" };
  let generation = 0;
  let activeInstall: { stop: AbortController; installDone: Promise<void> } | null = null;
  let activeSignIn: { stop: AbortController; signInDone: Promise<void> } | null = null;

  const setState = (next: ClaudeCodeInstallState): ClaudeCodeInstallState => {
    state = next;
    options.onChanged(next);
    return next;
  };

  const stopSignIn = async () => {
    const running = activeSignIn;
    if (!running) return;
    activeSignIn = null;
    running.stop.abort();
    await running.signInDone.catch(() => undefined);
  };

  const beginSignIn = (adapter: ClaudeCodeInstaller, token: number): ClaudeCodeInstallState => {
    if (token !== generation) return state;
    if (options.localOnly()) {
      return setState({ kind: "failed", reason: "local-mode" });
    }
    if (activeSignIn) {
      activeSignIn.stop.abort();
      activeSignIn = null;
    }
    const stop = new AbortController();
    const signal = AbortSignal.any([options.lifetime, stop.signal]);
    const current = setState({ kind: "awaiting-sign-in" });
    const { promise: signInDone, resolve: finishSignIn } = Promise.withResolvers<void>();
    const entry = { stop, signInDone };
    activeSignIn = entry;
    void (async () => {
      try {
        const outcome = await adapter.startSignIn({ signal });
        finishSignIn();
        if (activeSignIn !== entry || signal.aborted || token !== generation) return;
        if (outcome.kind === "signed-in") {
          const auth = await adapter.checkAuth();
          if (activeSignIn !== entry || signal.aborted || token !== generation) return;
          activeSignIn = null;
          if (auth.kind === "signed-in") {
            options.onClientsChanged();
            setState({ kind: "signed-in" });
          } else if (auth.kind === "no-plan") {
            setState({ kind: "no-plan" });
          } else {
            setState({ kind: "failed", reason: "sign-in-failed" });
          }
          return;
        }
        activeSignIn = null;
        if (outcome.kind === "no-plan") {
          setState({ kind: "no-plan" });
          return;
        }
        if (outcome.kind === "failed") {
          log.warn("agents.claudeCodeSignInFailed", {
            detail: outcome.detail ?? "unknown",
          });
          setState({ kind: "failed", reason: "sign-in-failed" });
        }
      } catch (error: unknown) {
        finishSignIn();
        if (activeSignIn === entry) activeSignIn = null;
        if (!signal.aborted && token === generation) {
          log.warn("agents.claudeCodeSignInError", {
            error: error instanceof Error ? error.name : "unknown",
          });
          setState({ kind: "failed", reason: "sign-in-failed" });
        }
      } finally {
        if (activeSignIn === entry) activeSignIn = null;
        finishSignIn();
      }
    })();
    return current;
  };

  const handOffAfterInstalled = async (
    adapter: ClaudeCodeInstaller,
    token: number,
    signal: AbortSignal,
  ): Promise<ClaudeCodeInstallState> => {
    if (token !== generation || signal.aborted) return state;
    options.onClientsChanged();
    const auth = await adapter.checkAuth();
    if (token !== generation || signal.aborted) return state;
    if (auth.kind === "signed-in") return setState({ kind: "signed-in" });
    if (auth.kind === "no-plan") return setState({ kind: "no-plan" });
    if (options.localOnly()) return setState({ kind: "failed", reason: "local-mode" });
    return beginSignIn(adapter, token);
  };

  return {
    async availability(): Promise<ClaudeCodeInstallAvailability> {
      const clients = await options.clients();
      const installed = installer ? (await installer.findBinary()) !== null : false;
      return {
        supported: installer !== undefined,
        installed,
        updatable: installed && (await installer?.updatable?.()) === true,
        cliAgentPresent: installed || clients.some((c) => CLI_CLIENT_IDS.has(c.id) && c.installed),
        directory: installer?.installDirectoryDisplay ?? "~/.local/bin",
      };
    },

    state(): ClaudeCodeInstallState {
      return state;
    },

    /** `update`: over the copy already here, where Anthropic's installer put it there. */
    async install({ update = false }: { update?: boolean } = {}): Promise<ClaudeCodeInstallState> {
      if (!installer) {
        return setState({ kind: "failed", reason: "unsupported" });
      }
      if (activeInstall) return state;

      // Claim the install slot synchronously before any await and hold it until the entire
      // install + auth-probe handoff settles, so rapid presses cannot race and Cancel during the
      // post-install auth probe never opens sign-in.
      const token = ++generation;
      const stop = new AbortController();
      const signal = AbortSignal.any([options.lifetime, stop.signal]);
      const { promise: installDone, resolve: finishInstall } = Promise.withResolvers<void>();
      const entry = { stop, installDone };
      activeInstall = entry;

      const release = () => {
        if (activeInstall === entry) activeInstall = null;
        finishInstall();
      };

      const existing = await installer.findBinary();
      const updates = existing !== null && update && (await installer.updatable?.()) === true;
      if (activeInstall !== entry || signal.aborted || token !== generation) {
        release();
        return state;
      }
      if (existing !== null && !updates) {
        finishInstall();
        try {
          return await handOffAfterInstalled(installer, token, signal);
        } finally {
          if (activeInstall === entry) activeInstall = null;
        }
      }

      if (options.localOnly()) {
        release();
        return setState({ kind: "failed", reason: "local-mode" });
      }
      if (installer.isRoot?.()) {
        release();
        return setState({ kind: "failed", reason: "root" });
      }

      await stopSignIn();
      if (activeInstall !== entry || signal.aborted || token !== generation) {
        release();
        return state;
      }
      if (options.localOnly()) {
        release();
        return setState({ kind: "failed", reason: "local-mode" });
      }

      // The explicit User press is the consent for downloading Anthropic's installer (ADR-0022).
      consent.choose(["agent-install"], INSTALLER_SERVICE);

      const directory = installer.installDirectoryDisplay;
      const started = setState({ kind: "installing", stage: "downloading", directory });

      void (async () => {
        try {
          const result = await installer.install({
            signal,
            ...(updates && { update: true }),
            onStage: (stage) => {
              if (activeInstall === entry && !signal.aborted && token === generation) {
                setState({ kind: "installing", stage, directory });
              }
            },
          });
          finishInstall();
          if (activeInstall !== entry || token !== generation) return;
          if (signal.aborted || result.kind === "cancelled") {
            setState(
              options.localOnly() ? { kind: "failed", reason: "local-mode" } : { kind: "idle" },
            );
            return;
          }
          if (result.kind === "failed") {
            log.warn("agents.claudeCodeInstallFailed", { reason: result.reason });
            setState({
              kind: "failed",
              reason: result.reason,
              ...(result.detail ? { detail: result.detail } : {}),
            });
            return;
          }
          await handOffAfterInstalled(installer, token, signal);
        } catch (error: unknown) {
          finishInstall();
          if (token !== generation) return;
          if (signal.aborted) {
            setState(
              options.localOnly() ? { kind: "failed", reason: "local-mode" } : { kind: "idle" },
            );
            return;
          }
          log.warn("agents.claudeCodeInstallError", {
            error: error instanceof Error ? error.name : "unknown",
          });
          setState({ kind: "failed", reason: "failed" });
        } finally {
          if (activeInstall === entry) activeInstall = null;
          finishInstall();
        }
      })();
      return started;
    },

    async openSignIn(): Promise<ClaudeCodeInstallState> {
      if (!installer) return setState({ kind: "failed", reason: "unsupported" });
      if (activeInstall) return state;
      if (options.localOnly()) return setState({ kind: "failed", reason: "local-mode" });
      const token = ++generation;
      const existing = await installer.findBinary();
      if (token !== generation) return state;
      if (existing === null) {
        return setState({ kind: "failed", reason: "failed" });
      }
      if (options.localOnly()) return setState({ kind: "failed", reason: "local-mode" });
      return beginSignIn(installer, token);
    },

    async checkAuth(): Promise<ClaudeCodeInstallState> {
      if (!installer) return setState({ kind: "failed", reason: "unsupported" });
      if (activeInstall) return state;
      const token = generation;
      const auth = await installer.checkAuth();
      if (token !== generation) return state;
      if (auth.kind === "signed-in") {
        await stopSignIn();
        if (token !== generation) return state;
        options.onClientsChanged();
        return setState({ kind: "signed-in" });
      }
      if (auth.kind === "no-plan") {
        await stopSignIn();
        if (token !== generation) return state;
        return setState({ kind: "no-plan" });
      }
      if (auth.kind === "missing") {
        await stopSignIn();
        if (token !== generation) return state;
        return setState({ kind: "failed", reason: "failed" });
      }
      return setState({ kind: "awaiting-sign-in", notYet: true });
    },

    async cancel(): Promise<ClaudeCodeInstallState> {
      generation += 1;
      const installing = activeInstall;
      activeInstall = null;
      if (installing) {
        installing.stop.abort();
        await installing.installDone.catch(() => undefined);
      }
      await stopSignIn();
      return setState({ kind: "idle" });
    },

    async onLocalOnlyChanged(): Promise<void> {
      if (!options.localOnly()) return;
      const hadActive =
        activeInstall !== null ||
        activeSignIn !== null ||
        state.kind === "installing" ||
        state.kind === "awaiting-sign-in";
      if (!hadActive) return;
      generation += 1;
      const installing = activeInstall;
      activeInstall = null;
      if (installing) {
        installing.stop.abort();
        await installing.installDone.catch(() => undefined);
      }
      await stopSignIn();
      setState({ kind: "failed", reason: "local-mode" });
    },

    async reset(): Promise<ClaudeCodeInstallState> {
      if (activeInstall) return state;
      generation += 1;
      await stopSignIn();
      return setState({ kind: "idle" });
    },
  };
}
