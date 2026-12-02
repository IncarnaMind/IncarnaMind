---
status: accepted (2026-12-02)
---

# A Note Check runs on Gemini CLI and Qwen Code in the background, held by a scratch home, exact versions and a watch

When the User presses Check with Gemini CLI or Qwen Code connected, its command line on this computer and no model set up in IncarnaMind, IncarnaMind runs the check on that program in the background over ACP v1 ([ADR-0026](0026-hosted-agents-over-acp.md), [ADR-0032](0032-a-check-runs-on-the-users-own-command-line-ai.md)): nothing opens, no chat is added, the Note says it is being checked with Stop beside it, and the marks land. Where any of what follows doesn't hold, Note conversations stay available and the check falls back to opening in the program with one plain line. [Issue](https://github.com/IncarnaMind/IncarnaMind/issues/4049)

Per [ADR-0026](0026-hosted-agents-over-acp.md), Gemini CLI is supported on a paid Gemini API key only; IncarnaMind never offers, checks or depends on Gemini CLI's Google sign-in.

## Why a scratch home and exact versions

Inspecting the pinned `0.71.1` Gemini CLI and `0.29.1` Qwen Code bundles showed three reasons neither program can run a sealed background Check against the User's real program folder (`~/.gemini` or `~/.qwen`):

1. **Files written into the User's folder.** Gemini CLI `0.71.1` has no flag to turn off chat recording under `--acp`, so every run writes a session JSONL file containing tool results (including Note text) under `~/.gemini/tmp/<project>/chats` and appends to `~/.gemini/projects.json`. Qwen Code `0.29.1`, even with `--safe-mode --no-chat-recording --no-telemetry`, still writes usage records (`usage_record.jsonl`, `usage/token-usage-*.jsonl`), `installation_id`, `output-language.md`, `tmp/<hash>/scheduled_tasks.lock`, and touches `settings.json` inside `~/.qwen`.
2. **User configuration that escapes tool flags.** In Gemini CLI `0.71.1`, `tools.core = []` gates built-ins only; a User's `tools.discoveryCommand` and `tools.callCommand` still run with the full environment, and `~/.gemini/GEMINI.md` joins the system prompt.
3. **Default-on usage statistics and unverified future releases.** Both programs enable usage statistics by default (`privacy.usageStatisticsEnabled` -> `play.googleapis.com` in Gemini CLI; `QWEN_USAGE_STATISTICS_ENABLED` / `privacy.usageStatisticsEnabled` -> `gb4w8c3ygj-default-sea.rum.aliyuncs.com` and `models.dev` catalog refreshes in Qwen Code; `--no-telemetry` covers OpenTelemetry only). In Qwen Code `0.29.1`, `--safe-mode` ignores `--core-tools`, so built-ins are removed by an explicit `--exclude-tools` list verified 1-for-1 against the release's `ToolNames`. A future release could add a built-in tool or change flag semantics, so sealed Checks are gated to the exact whole version strings read and tested (`0.71.1` and `0.29.1`).

## The run

Each sealed Check creates a private `0700` scratch folder in `tmpdir()` (marked with a per-program dotfile for crash sweeping) and removes it whole in `finally`. Neither program reads or writes the User's real `~/.gemini` or `~/.qwen`.

### Gemini CLI (`0.71.1` exact)

`gemini --acp -e none --policy <scratch/sealed.toml> --allowed-mcp-server-names incarnamind-note`, with `cwd = <scratch>` and:

- **Scratch home (`GEMINI_CLI_HOME=<scratch>/home`).** Contains `.gemini/settings.json` (`0600`) setting `security.auth.selectedType: "gemini-api-key"`, `privacy.usageStatisticsEnabled: false`, `telemetry.enabled: false`, and `general.enableAutoUpdate: false`. The User's `~/.gemini` is never read or written.
- **Workspace settings (`<scratch>/.gemini/settings.json`, `0600`).** Sets `tools.core: []`, `skills.enabled: false`, `hooksConfig.enabled: false`, `experimental.autoMemory: false`, `general.enableAutoUpdate: false`, `telemetry.enabled: false`, `privacy.usageStatisticsEnabled: false`, and `mcp.allowed: ["incarnamind-note"]`. `GEMINI_CLI_TRUST_WORKSPACE=true` applies strictly to this IncarnaMind-owned scratch folder so workspace settings still take effect when an organisation's system settings turn on `security.folderTrust.enabled`.
- **Policy (`--policy <scratch/sealed.toml>`, `0600`).** User-tier (Tier 4) TOML allowing only the run's exact six `mcp_incarnamind-note_<tool>` names (`priority = 500`, `4.500`) and denying `*` (`priority = 450`, `4.450`), so any machine-level System Settings or Admin Policy (Tier 5, `5.xxx`) stays untouched and always outranks IncarnaMind's allow rule.
- **Instructions and server.** Check instructions travel in `<scratch>/system.md` (`0600`) via `GEMINI_SYSTEM_MD` (never on argv). Our per-run Check MCP server (`incarnamind-note`) is attached over ACP `session/new` with its grant token in the server's env, never on disk.
- **API key.** Reaches Gemini CLI via the User's environment (`GEMINI_API_KEY` / `GOOGLE_API_KEY`), as documented in Gemini CLI's README ("Option 2: Gemini API Key — `export GEMINI_API_KEY=...`"). A User whose key lives only inside `~/.gemini` (which a sealed Check never reads) gets no background Check on Gemini CLI and sees the plain line pointing them to ask in Gemini CLI instead.

### Qwen Code (`0.29.1` exact)

`qwen --acp --safe-mode --approval-mode default --no-chat-recording --no-telemetry --mcp-config <scratch/mcp.json> --allowed-mcp-server-names incarnamind-note --exclude-tools <each of 71 ToolNames>`, with `cwd = <scratch>` and:

- **Scratch home (`QWEN_HOME=<scratch>/qwen-home`).** Contains `settings.json` (`0600`, mirrored into `<scratch>/.qwen/settings.json`) setting `privacy.usageStatisticsEnabled: false`, `telemetry.enabled: false`, `general.disableAutoUpdate: true`, and `model.catalogRefresh: false`. The User's `~/.qwen` is never read or written.
- **Usage statistics and update switches.** Child env sets `QWEN_USAGE_STATISTICS_ENABLED=false`, `QWEN_TELEMETRY_ENABLED=false`, and `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true`.
- **Instructions and server.** Check instructions travel in `<scratch>/system.md` (`0600`) via `QWEN_SYSTEM_MD` (never on argv, avoiding Windows `qwen.cmd` multi-line truncation). `<scratch>/mcp.json` (`0600`) registers only `incarnamind-note` with `alwaysLoadTools: true` and zero grant token on disk; the grant token passes strictly through child env.
- **API key.** Reaches Qwen Code via the User's environment (`OPENAI_API_KEY` / `DASHSCOPE_API_KEY` / etc.). A User whose credentials live only inside `~/.qwen` gets no background Check on Qwen Code and can still use Note conversations or ask in Qwen Code's window.

## Before every run

1. Binary resolved from the login shell's `PATH` (or `~/.local/bin`).
2. `--version` parsed as the **whole** version string (`X.Y.Z` plus any prerelease/build suffix):
   - Below `0.71.1` / `0.29.1`: reported as `too-old` with the update line.
   - Outside the exact sealed set (`0.71.1` for Gemini CLI, `0.29.1` for Qwen Code — including `0.71.2`, `0.72.0`, `0.71.1-nightly`, `0.29.1-preview.3`, `0.30.0`): Note conversations still run, and Check returns `check-unsupported` ("This version of {agent} can’t run background checks. Open the check in {agent}.").
3. Any existing machine-level system settings file (`/Library/Application Support/GeminiCli/settings.json`, `/etc/gemini-cli/settings.json`, `C:\ProgramData\gemini-cli\settings.json`, and Qwen's equivalents, or their `*_SYSTEM_SETTINGS_PATH` overrides) is read read-only: if unreadable, invalid JSON, disabling MCP, or excluding/omitting `incarnamind-note`, the Check refuses before starting.

## While it runs

IncarnaMind waits for `tools/list` on the Check grant server before sending `session/prompt`, then watches every JSON-RPC message on the ACP stream (`src/main/acpAdapter.ts`):

- **Allowed `session/update` kinds:** `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, and passive metadata (`available_commands_update`, `usage_update`). Any other update kind (such as `current_mode_update`) stops the run immediately as `isolation`.
- **Tool calls and permission asks:** Only calls directly naming one of the six Check Tools on `incarnamind-note` (verified by structured `_meta`, double-underscore prefix, or Gemini `toolCallId` corroborated by exact unprefixed `title`) pass. Any other tool call or any `session/request_permission` outside `incarnamind-note` is refused and stops the run immediately as `isolation`.
- **What a Check may reach:** Only our Check MCP server over stdio/Unix socket and the User's configured model endpoint (`generativelanguage.googleapis.com` for Gemini API key; the User's configured provider host for Qwen Code). No usage statistics, catalog refresh, update check, other MCP server, or local tool may run.

## Stop and what is left

Stop, quit, disconnect, Local mode, consent revocation, or the Note leaving reach sends `session/cancel`, ends the child's process group/tree, revokes the grant, and removes `<scratch>` (including its scratch home, `system.md`, `sealed.toml`, and `mcp.json`) in `finally`. Any folder left after a crash is removed on next startup by `sweepGeminiRuns` / `sweepQwenRuns`.

In Note conversations (separate from sealed Checks), `<conversation>/.gemini/settings.json` and `<conversation>/.qwen/settings.json` are overwritten whole on every turn without reading prior contents, so a prior turn cannot plant hooks, allowed tools, or servers for later turns.

## What the User is told

- Gemini CLI connect consent: "Note requests run Gemini CLI in the note’s conversation; background checks use your Gemini API key."
- Qwen Code connect consent: "Note requests run Qwen Code in the note’s conversation; background checks run on checked versions only."
- Unverified version on Check: "This version of {agent} can’t run background checks. Open the check in {agent}."

## Measured, and not

On macOS with the real pinned `0.71.1` Gemini CLI and `0.29.1` Qwen Code binaries under a Seatbelt profile permitting only the localhost model stub and a localhost recording proxy (zero external network calls):

- **Hostile-home sealing (both programs):** A real test HOME populated with a `tools.discoveryCommand` canary, `tools.callCommand`, a global `GEMINI.md` / `QWEN.md` marker sentence, hooks, extensions, `evil-mcp`, and priority-999 user policies (Gemini) / `permissions.allow` (Qwen) left the canary absent, the marker absent from every model request, zero foreign MCP servers started, exactly the six Check Tools exposed, and a recursive byte-for-byte listing of the real test HOME identical before and after the run.
- **Usage statistics (fail-first proof, both programs):** Removing the usage-statistics switch caused the recording proxy inside Seatbelt to fail the test by catching `CONNECT play.googleapis.com:443` (Gemini CLI) and `CONNECT gb4w8c3ygj-default-sea.rum.aliyuncs.com:443` + `CONNECT models.dev:443` (Qwen Code). With the switches active, the recording proxy saw zero requests on both programs.
- **Workspace trust (Gemini CLI):** With `security.folderTrust.enabled: true` in system settings, removing `GEMINI_CLI_TRUST_WORKSPACE=true` caused Gemini `0.71.1` to ignore workspace `tools.core: []` and expose 15 built-in tools; with it set, 0 built-in tools and only our 6 Check Tools were exposed.
- **Qwen `QWEN_SYSTEM_MD` & `ToolNames`:** Multi-line instructions containing double and single quotes arrived intact in the model request without appearing on argv; `QWEN_BUILTIN_TOOLS` matched all 71 entries of `0.29.1`'s `ToolNames` 1-for-1.
- **Admin Policy (Gemini CLI):** Verified directly against Gemini `0.71.1`'s `PolicyEngine` that an Admin Tier 5 `deny` (`5.1`) outranks our User Tier 4 `allow` (`4.5`).

Not verified: Windows and Linux with the real vendor binaries, enterprise cloud policies fetched by an organisation's account, and non-API-key auth flows (excluded for Gemini CLI per ADR-0026).
