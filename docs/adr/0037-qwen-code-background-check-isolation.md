---
status: accepted (2026-12-02)
---

# A Note Check runs on Qwen Code in the background, held by a scratch home, exact versions and a watch

When the User presses Check with Qwen Code connected, its command line on this computer and no model set up in IncarnaMind, IncarnaMind runs the check on Qwen Code in the background over ACP v1 ([ADR-0026](0026-hosted-agents-over-acp.md), [ADR-0032](0032-a-check-runs-on-the-users-own-command-line-ai.md)): nothing opens, no chat is added, the Note says it is being checked with Stop beside it, and the marks land. Versions below `0.29.1` (such as `0.28.0`) fail the minimum-version check for both Note conversations and Checks and ask the User to update. On `0.29.1` and later versions where a sealed Check condition doesn't hold (an unverified newer version, blocking managed settings, or no shell API key), Note conversations stay available and the check falls back with one plain line telling the User to ask for the check in the Note's conversation. [Issue](https://github.com/IncarnaMind/IncarnaMind/issues/4049)

IncarnaMind never prompts the User to sign in to Qwen Code.

## Who gets a sealed background Check (and why this is intended)

Asking for a check inside a Note's conversation (#4062) is the primary way every Qwen Code User gets a check, using whatever sign-in or settings they already keep in `~/.qwen`. The sealed background Check is a bonus that deliberately never reads `~/.qwen`, Keychain, or `.env` files outside its scratch folder: that boundary is the seal. In an installed macOS app launched from the Dock, `createLoginShellProcesses()` captures the User's login shell environment once at startup (on Windows, `process.env`). As a result, a sealed background Check succeeds only when the exact verified version (`0.29.1`) is installed and credentials reach the app through that environment: a complete OpenAI-compatible environment tuple (`OPENAI_API_KEY` together with `OPENAI_BASE_URL` and `OPENAI_MODEL` / `QWEN_MODEL` — in practice almost nobody, since Qwen OAuth, Coding Plan, Bailian wizard setup, and a bare `DASHSCOPE_API_KEY` live in `~/.qwen`). This narrow reach is intended: IncarnaMind does not widen where a sealed Check looks for keys, and shows one plain line pointing Users without a shell API key to ask for the check in the Note's conversation.

## Why a scratch home and exact versions

Inspecting the pinned `0.29.1` Qwen Code bundle showed three reasons Qwen Code cannot run a sealed background Check against the User's real `~/.qwen` folder:

1. **Files written into the User's folder.** Qwen Code `0.29.1`, even with `--safe-mode --no-chat-recording --no-telemetry`, still writes usage records (`usage_record.jsonl`, `usage/token-usage-*.jsonl`), `installation_id`, `output-language.md`, `tmp/<hash>/scheduled_tasks.lock`, and touches `settings.json` inside `~/.qwen`.
2. **User configuration and `.env` climbing that escape tool flags.** In Qwen Code `0.29.1`, `findEnvFiles(settings, cwd)` climbs parent directories and reads `os.homedir()/.qwen/.env` and `os.homedir()/.env` even when `QWEN_HOME` is redirected, unless `cwd === os.homedir()`. User-level `tools.discoveryCommand`, `hooks`, extensions, and `QWEN.md` also load from `~/.qwen`.
3. **Default-on usage statistics and unverified future releases.** Qwen Code enables usage statistics and `models.dev` catalog refreshes by default (`QWEN_USAGE_STATISTICS_ENABLED` / `privacy.usageStatisticsEnabled` -> `gb4w8c3ygj-default-sea.rum.aliyuncs.com`; `--no-telemetry` covers OpenTelemetry only). In Qwen Code `0.29.1`, `--safe-mode` ignores `--core-tools`, so built-ins are removed by an explicit `--exclude-tools` list verified 1-for-1 against the release's `ToolNames`. A future release could add a built-in tool or change flag semantics, so sealed Checks are gated to the exact whole version string read and tested (`0.29.1`).

## The run

Each sealed Check creates a private `0700` scratch folder in `tmpdir()` (marked with `.incarnamind-qwen-check` for crash sweeping) and removes it whole in `finally`. Qwen Code receives `HOME`, `USERPROFILE`, `TMPDIR`, `TMP`, `TEMP`, and XDG directories (`XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`) pointing strictly inside `scratch`, plus empty `0600` `.env` stop-files so it never climbs above `scratch` or touches the User's real home or outer temp root. IncarnaMind never sets `QWEN_CODE_SYSTEM_SETTINGS_PATH` or `QWEN_CODE_SYSTEM_DEFAULTS_PATH` on the child.

`qwen --acp --safe-mode --approval-mode default --no-chat-recording --no-telemetry --mcp-config <scratch/mcp.json> --allowed-mcp-server-names incarnamind-note --exclude-tools <each of 71 ToolNames>`, with `cwd = <scratch>/home` and:

- **Scratch home and temp (`cwd`, `HOME`, `USERPROFILE` = `<scratch>/home`; `QWEN_HOME` = `<scratch>/home/.qwen`; `TMPDIR`, `TMP`, `TEMP` = `<scratch>/tmp`).** Because `cwd === HOME`, Qwen's `findEnvFiles` short-circuits before climbing any parent directory (even if `security.folderTrust.enabled` is true) and reads only inside `<scratch>/home`. `<scratch>/home/.qwen/settings.json` (`0600`) sets `privacy.usageStatisticsEnabled: false`, `telemetry.enabled: false`, `general.disableAutoUpdate: true`, and `model.catalogRefresh: false`, beside empty `.env` files at `<scratch>/home/.qwen/.env` and `<scratch>/home/.env`.
- **Usage statistics and update switches.** Child env sets `QWEN_USAGE_STATISTICS_ENABLED=false`, `QWEN_TELEMETRY_ENABLED=false`, and `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true`.
- **Instructions and server.** Check instructions travel in `<scratch>/system.md` (`0600`) via `QWEN_SYSTEM_MD` (never on argv, avoiding Windows `qwen.cmd` multi-line truncation). `<scratch>/mcp.json` (`0600`) registers only `incarnamind-note` with `alwaysLoadTools: true` and zero grant token on disk; the grant token passes strictly through child env.

## Before every run

1. Binary resolved from the login shell's `PATH` (or `~/.local/bin`).
2. `--version` parsed as an exact whole semver token (`parseWholeSemver`): trailing garbage (`0.29.1.4`, `0.29.1~rc1`), empty output, and missing versions are rejected as `unsupported`.
   - Below `0.29.1`: reported as `too-old` with the update line.
   - Outside the exact sealed set (`0.29.1` — including `0.29.1-preview.3`, `0.29.2`, `0.30.0`): Note conversations still run, and Check returns `check-unsupported` pointing the User to ask for a check in the Note's conversation.
3. Both machine-level managed files (`settings.json` and `system-defaults.json` under `/Library/Application Support/QwenCode/`, `/etc/qwen-code/`, `C:\ProgramData\qwen-code\`, or their `QWEN_CODE_SYSTEM_SETTINGS_PATH` and `QWEN_CODE_SYSTEM_DEFAULTS_PATH` overrides, resolved case-insensitively on Windows) are read read-only through one shared gate at eligibility and launch against a strict allowlist (`MANAGED_SETTINGS_ALLOWLIST`). Any unreadable file, invalid JSON, unallowlisted key (including `tools`, `hooks`, `mcpServers`, `extensions`), setting that enables usage statistics, telemetry, catalog refresh, or auto-updates, or `mcp` rule disabling or excluding `incarnamind-note` fails closed to Note conversations only (`managed-settings`), surfaced both before connecting and on Check.

## While it runs

IncarnaMind waits for `tools/list` on the Check grant server before sending `session/prompt`, then watches every JSON-RPC message on the ACP stream (`src/main/acpAdapter.ts`):

- **Allowed `session/update` kinds:** `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, and passive metadata (`available_commands_update`, `usage_update`). Any other update kind (such as `current_mode_update`) stops the run immediately as `isolation`.
- **Tool calls and permission asks:** Auto-approval and progress matching (`directOurAcpTool` / `isDirectOurAcpServer`) require explicit `name` / `_meta.toolName` or unambiguous double-underscore `mcp__<server>__<tool>` — never bare `title`. Any other tool call or any `session/request_permission` outside `incarnamind-note` is refused and stops the run immediately as `isolation`.
- **What a Check may reach:** Only our Check MCP server over stdio/Unix socket and the User's configured model endpoint. No usage statistics, catalog refresh, update check, other MCP server, or local tool may run.

## Note conversations, probes, stop, and what is left

- **Statistics off in every run the app starts:** Note conversations write `privacy.usageStatisticsEnabled: false`, `telemetry.enabled: false`, and `model.catalogRefresh: false` (plus `QWEN_USAGE_STATISTICS_ENABLED=false`, `QWEN_TELEMETRY_ENABLED=false`, and `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true`) into IncarnaMind's own conversation folder (`<conversation>/.qwen/settings.json`), never modifying the User's own `~/.qwen`. ACP `initialize` probes (`probeQwenAcp`) run inside an isolated temporary folder with statistics disabled and remove that folder in `finally`.
- **Symlink-safe workspace settings writes:** Before every Note conversation turn, `replaceWorkspaceSettingsFile` resolves `realpath(cwd)`, rejects symlinks or non-directories at `.qwen`, verifies the resolved subdir stays inside `cwd`, rejects symlinks or non-regular files at `settings.json`, writes an exclusive `O_CREAT | O_EXCL | O_NOFOLLOW` (`0600`) temporary file, and atomically renames it into place. On refusal, the turn fails as `unsafe-settings` without spawning the CLI.
- **Stop and delete:** Stop, quit, disconnect, Local mode, consent revocation, or the Note leaving reach sends `session/cancel`, ends the child's process group/tree, revokes the grant, and removes `<scratch>` in `finally` (with startup sweeping for crashes via `sweepQwenRuns`). Qwen Code `0.29.1` offers no ACP `session/delete` or non-interactive purge command, so deleting a Note conversation removes IncarnaMind's copy and working folder while telling the User plainly that Qwen Code keeps its own copy under `~/.qwen/projects`.

## What the User is told

- Qwen Code connect consent: "Note requests run Qwen Code in the note’s conversation; ask for a check there, or use a checked version with an API key for background checks."
- Managed settings blocking sealed Checks: "Settings on this computer limit {agent} to note conversations; ask for a check in the note’s conversation."
- Missing shell API key on sealed Check: "{agent} has no API key for background checks here. Ask for a check in this note’s conversation."
- Unverified version on sealed Check: "This version of {agent} can’t run background checks. Ask for a check in this note’s conversation."

## Measured, and not

On macOS with the real pinned `0.29.1` Qwen Code binary under a Seatbelt profile permitting only the localhost model stub and a localhost recording proxy (zero external network calls, also wired into `.github/workflows/nightly.yml` as `acp-real-macos`):

- **Hostile-home and `.env`-climb sealing with positive controls:** An unsealed positive control ran beside the sealed test and verified every canary actually fires when unsealed: `tools.discoveryCommand` (with `QWEN_CODE_LEGACY_MCP_BLOCKING=1`), `hooks` (`SessionStart` and `UserPromptSubmit`), `evil-mcp`, `QWEN.md`, and parent / real-home `.env` (base URL, model, runtime-folder, and settings-path overrides). Under `runQwenSealedCheck`, every canary stayed silent, only our 6 Check Tools were exposed, zero requests hit the recording proxy, and both the real test HOME and outer temp root were byte-for-byte identical before and after the run.
- **Usage statistics fail-first proofs across sealed Checks, Note conversations, and ACP probes:** Removing the statistics switches caused the recording proxy under Seatbelt to catch `CONNECT gb4w8c3ygj-default-sea.rum.aliyuncs.com:443` and `CONNECT models.dev:443` in sealed Checks, Note conversations, and `initialize` probes. With the switches active, all three paths produced zero proxy requests while leaving the User's own `~/.qwen` untouched.
- **Qwen `QWEN_SYSTEM_MD` & `ToolNames`:** Multi-line instructions containing double and single quotes arrived intact in the model request without appearing on argv; `QWEN_BUILTIN_TOOLS` matched all 71 entries of `0.29.1`'s `ToolNames` 1-for-1.

Not verified: Windows and Linux with the real vendor binary, and enterprise cloud policies fetched by an organisation's account.
