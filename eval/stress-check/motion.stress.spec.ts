import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { chmod, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFromAllByKey } from "../../e2e/all";
import {
  acceptPlainTextKeys,
  claudeCodeInHome,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  exportFromMenu,
  frontMind,
  launchApp,
  noteCheck,
  openExportOptions,
  openShareSheet,
  pointAndClick,
  removeDataFolder,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  writeNote,
} from "../../e2e/app";
import type { CoreBridge } from "../../src/core/api";
import { buildReferenceCorpus, buildTruthNote, type TruthSentence } from "./fixtures";

const RESULTS_DIR = resolve(__dirname, "..", "results");
mkdirSync(RESULTS_DIR, { recursive: true });
const MOTION_FILE = join(RESULTS_DIR, "motion-audit.jsonl");
const STRESS_OWN_AI = resolve(__dirname, "stressOwnAi.mjs");

const LAYOUT_PROPERTIES = new Set([
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "margin",
  "marginTop",
  "marginBottom",
  "marginLeft",
  "marginRight",
  "padding",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
]);

interface RecordedAnimation {
  target: string;
  properties: string[];
  layoutProperties: string[];
  duration: number | string;
  delay: number;
  easing: string;
  playState: string;
  iterations: number | string;
}

interface MotionSample {
  moment: string;
  scale: "small" | "stress";
  reducedMotion: boolean;
  frameCount: number;
  droppedFrames: number;
  maxFrameMs: number;
  p95FrameMs: number;
  animations: RecordedAnimation[];
  layoutViolations: RecordedAnimation[];
}

function recordMotion(sample: Record<string, unknown>) {
  appendFileSync(MOTION_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...sample })}\n`);
}

/**
 * Instruments the window to collect requestAnimationFrame deltas AND document.getAnimations()
 * snapshots during an interactive moment.
 */
async function measureMoment(
  window: Page,
  moment: string,
  scale: "small" | "stress",
  reducedMotion: boolean,
  action: () => Promise<void>,
  settleMs = 450,
): Promise<MotionSample> {
  await window.evaluate(() => {
    const win = globalThis as unknown as {
      __motionRec?: {
        active: boolean;
        deltas: number[];
        last: number;
        seen: Map<string, Record<string, unknown>>;
      };
    };
    const rec = {
      active: true,
      deltas: [] as number[],
      last: performance.now(),
      seen: new Map<string, Record<string, unknown>>(),
    };
    win.__motionRec = rec;
    const captureAnimations = () => {
      for (const anim of document.getAnimations()) {
        const eff = anim.effect as KeyframeEffect | null;
        const el = eff?.target as HTMLElement | null;
        const testId = el?.getAttribute?.("data-testid") ?? "";
        const cls =
          typeof el?.className === "string" ? el.className.split(/\s+/).slice(0, 2).join(".") : "";
        const target = `${el?.tagName?.toLowerCase() ?? "unknown"}${testId ? `[${testId}]` : cls ? `.${cls}` : ""}`;
        const frames = eff?.getKeyframes?.() ?? [];
        const props = new Set<string>();
        for (const f of frames) {
          for (const key of Object.keys(f)) {
            if (!["offset", "computedOffset", "easing", "composite"].includes(key)) props.add(key);
          }
        }
        const timing = eff?.getTiming?.();
        const delay = typeof timing?.delay === "number" ? timing.delay : 0;
        const key = `${target}|${[...props].sort().join(",")}|${String(timing?.duration ?? "")}|${delay}`;
        if (!rec.seen.has(key)) {
          rec.seen.set(key, {
            target,
            properties: [...props],
            duration: timing?.duration ?? "auto",
            delay,
            easing: timing?.easing ?? "linear",
            playState: anim.playState,
            iterations: timing?.iterations ?? 1,
          });
        }
      }
    };
    const tick = (now: number) => {
      if (!rec.active) return;
      rec.deltas.push(now - rec.last);
      rec.last = now;
      captureAnimations();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await action();
  await window.waitForTimeout(settleMs);

  const raw = await window.evaluate(() => {
    const win = globalThis as unknown as {
      __motionRec?: {
        active: boolean;
        deltas: number[];
        seen: Map<string, Record<string, unknown>>;
      };
    };
    const rec = win.__motionRec;
    if (!rec) return { deltas: [] as number[], anims: [] as Record<string, unknown>[] };
    rec.active = false;
    return { deltas: rec.deltas, anims: [...rec.seen.values()] };
  });

  const sorted = [...raw.deltas].sort((a, b) => a - b);
  const droppedFrames = raw.deltas.filter((d) => d > 32).length;
  const maxFrameMs = Math.round((sorted.at(-1) ?? 0) * 10) / 10;
  const p95FrameMs = Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 10) / 10;

  const animations: RecordedAnimation[] = raw.anims.map((a) => {
    const properties = (a.properties as string[]) ?? [];
    return {
      target: String(a.target ?? ""),
      properties,
      layoutProperties: properties.filter((p) => LAYOUT_PROPERTIES.has(p)),
      duration: a.duration as number | string,
      delay: typeof a.delay === "number" ? a.delay : 0,
      easing: String(a.easing ?? ""),
      playState: String(a.playState ?? ""),
      iterations: a.iterations as number | string,
    };
  });
  const layoutViolations = animations.filter((a) => a.layoutProperties.length > 0);
  const sample: MotionSample = {
    moment,
    scale,
    reducedMotion,
    frameCount: raw.deltas.length,
    droppedFrames,
    maxFrameMs,
    p95FrameMs,
    animations,
    layoutViolations,
  };
  recordMotion(sample as unknown as Record<string, unknown>);
  return sample;
}

/** Samples CPU % of the Electron process tree at rest over 3 seconds using exact PIDs. */
function sampleIdleCpuPercent(rootPid: number): { totalCpuPct: number; activePids: number } {
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,%cpu="], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const rows = out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = l.match(/^(\d+)\s+(\d+)\s+([\d.]+)$/);
        return m ? { pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]) } : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const pids = new Set<number>([rootPid]);
    let added = true;
    while (added) {
      added = false;
      for (const r of rows) {
        if (pids.has(r.ppid) && !pids.has(r.pid)) {
          pids.add(r.pid);
          added = true;
        }
      }
    }
    const matching = rows.filter((r) => pids.has(r.pid));
    const totalCpuPct = Math.round(matching.reduce((s, r) => s + r.cpu, 0) * 10) / 10;
    return { totalCpuPct, activePids: matching.length };
  } catch {
    return { totalCpuPct: 0, activePids: 0 };
  }
}

test.describe("Motion Audit for Check Screens (#4226)", () => {
  test("Audit animations, rAF frame times, reduced motion, tab switch replay & idle CPU (small 10 vs stress 200)", async () => {
    for (const cfg of [
      { scale: "small" as const, sentences: 10 },
      { scale: "stress" as const, sentences: 200 },
    ]) {
      const dataDir = await createDataFolder();
      const sources = await realpath(await createDataFolder());
      const home = await realpath(await createDataFolder());
      const bin = await realpath(await createDataFolder());
      const out = await realpath(await createDataFolder());
      const configPath = join(bin, "stress-config.json");

      try {
        await writeFile(
          join(bin, "claude"),
          `#!/bin/sh\nexec "${process.execPath}" "${STRESS_OWN_AI}" "$@"\n`,
        );
        await chmod(join(bin, "claude"), 0o755);
        await claudeCodeInHome(home);

        const corpusPath = join(sources, "Maritime Register 2025.md");
        await writeFile(corpusPath, buildReferenceCorpus("en", 220));
        const truth: TruthSentence[] = buildTruthNote(cfg.sentences, "en");
        writeFileSync(
          configPath,
          JSON.stringify({
            mode: "normal",
            truth: truth.map((t) => ({
              match: t.text,
              verdict:
                t.expected === "not-found"
                  ? "not found"
                  : t.expected === "own-view"
                    ? "own view"
                    : t.expected,
              sourceQuote: t.sourceQuote,
              wrongFragment: t.wrongFragment,
              rightFragment: t.rightFragment,
            })),
          }),
        );

        const { app, window } = await launchApp(dataDir, {
          home,
          ownAi: join(bin, "claude"),
          extraEnv: { INCARNAMIND_STRESS_CONFIG: configPath },
        });
        try {
          await acceptPlainTextKeys(window);
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          const folderId = await window.evaluate(async (file) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const folder = await bridge.createLibraryGroup({
              name: "Motion Audit",
              description: "",
            });
            await bridge.addDocuments([file], { groupId: folder.id });
            await bridge.setAgentsEnabled(true);
            await bridge.connectAgent({
              name: "Claude Code",
              client: "claude-code",
              folderIds: [folder.id],
            });
            return folder.id;
          }, corpusPath);
          await expectReadyDocuments(window, 1);

          const mindA = await writeNote(
            window,
            `Motion Note ${cfg.sentences}`,
            truth.map((t) => ({ text: t.text })),
            { folderId },
          );
          const mindB = await writeNote(
            window,
            "Second Note for Tab Switch",
            [{ text: "Plain second note." }],
            { folderId },
          );
          await openFromAllByKey(window, `mind:${mindA}`);
          await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindA);

          // 1. Check run & Marks arriving
          const marksSample = await measureMoment(
            window,
            "check-marks-arriving",
            cfg.scale,
            false,
            async () => {
              await pointAndClick(window, noteCheck(window));
              await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking", {
                timeout: 180_000,
              });
            },
          );
          expect(marksSample.layoutViolations, "check-marks-arriving layout animations").toEqual(
            [],
          );
          // Assert arriving claim marks use opacity-only fade (150ms), zero slide (transform), and zero stagger delay!
          const markRevealCss = await window.evaluate(() => {
            const probe = document.createElement("button");
            probe.className = "margin-check claim-mark margin-check--reveal";
            probe.style.setProperty("--reveal-delay", "120ms");
            document.body.append(probe);
            const style = getComputedStyle(probe);
            const name = style.animationName;
            const duration = style.animationDuration;
            const delay = style.animationDelay;
            const anim = probe.getAnimations()[0];
            const frames = (anim?.effect as KeyframeEffect | null)?.getKeyframes?.() ?? [];
            const animatedProps = new Set<string>();
            for (const f of frames) {
              for (const k of Object.keys(f)) {
                if (!["offset", "computedOffset", "easing", "composite"].includes(k)) {
                  animatedProps.add(k);
                }
              }
            }
            probe.remove();
            return { name, duration, delay, animatedProps: [...animatedProps] };
          });
          expect(markRevealCss.name).toBe("margin-check-in");
          expect(markRevealCss.duration).toBe("0.15s");
          expect(markRevealCss.delay).toBe("0s");
          expect(markRevealCss.animatedProps).toEqual(["opacity"]);
          const markAnims = marksSample.animations.filter((a) => a.target.includes("claim-mark"));
          for (const anim of markAnims) {
            expect(anim.properties, "arriving claim mark must animate opacity only").toEqual([
              "opacity",
            ]);
            expect(anim.delay, "arriving claim mark must have zero stagger delay").toBe(0);
          }

          // 2. Claim card popover open + close
          const contradicted = window
            .locator('[data-testid="claim-mark"][data-check="contradicted"]')
            .first();
          const claimCardSample = await measureMoment(
            window,
            "claim-card-open",
            cfg.scale,
            false,
            async () => {
              await pointAndClick(window, contradicted);
              await expect(window.getByTestId("claim-card")).toBeVisible();
            },
          );
          expect(claimCardSample.layoutViolations, "claim-card-open layout animations").toEqual([]);
          await window.keyboard.press("Escape");

          // 3. Check summary card open + close
          const checkCardSample = await measureMoment(
            window,
            "check-summary-card-open",
            cfg.scale,
            false,
            async () => {
              await pointAndClick(window, noteCheck(window));
              await expect(window.getByTestId("check-card")).toBeVisible();
            },
          );
          expect(
            checkCardSample.layoutViolations,
            "check-summary-card-open layout animations",
          ).toEqual([]);
          await window.keyboard.press("Escape");

          // 4. Tab switch away and back -> must NOT replay Check Mark animations!
          await openFromAllByKey(window, `mind:${mindB}`);
          await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindB);
          const tabSwitchSample = await measureMoment(
            window,
            "tab-switch-back-to-checked-note",
            cfg.scale,
            false,
            async () => {
              await openFromAllByKey(window, `mind:${mindA}`);
              await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindA);
            },
          );
          expect(tabSwitchSample.layoutViolations, "tab-switch layout animations").toEqual([]);
          expect(
            tabSwitchSample.animations.filter((a) => a.target.includes("claim-mark")),
            "tab switch must not replay claim-mark animations",
          ).toEqual([]);

          // 5. Export dialog & Share dialog & Export result line
          await setOutputLocation(window, out);
          const exportDialogSample = await measureMoment(
            window,
            "export-dialog-open",
            cfg.scale,
            false,
            async () => {
              await openExportOptions(window);
              await expect(window.getByTestId("export-dialog")).toBeVisible();
            },
          );
          expect(
            exportDialogSample.layoutViolations,
            "export-dialog-open layout animations",
          ).toEqual([]);
          await window.keyboard.press("Escape");

          const shareDialogSample = await measureMoment(
            window,
            "share-dialog-open",
            cfg.scale,
            false,
            async () => {
              await openShareSheet(window);
              await expect(window.getByTestId("share-dialog")).toBeVisible();
            },
          );
          expect(shareDialogSample.layoutViolations, "share-dialog-open layout animations").toEqual(
            [],
          );
          await window.keyboard.press("Escape");

          const exportResultSample = await measureMoment(
            window,
            "export-result-line",
            cfg.scale,
            false,
            async () => {
              await exportFromMenu(window, "docx");
              await expect(window.getByTestId("export-result")).toBeVisible();
            },
          );
          expect(
            exportResultSample.layoutViolations,
            "export-result-line layout animations",
          ).toEqual([]);

          // 6. Reduced motion mode: Claim card popover must NOT animate transform/scale, fade only
          await window.emulateMedia({ reducedMotion: "reduce" });
          const reducedSample = await measureMoment(
            window,
            "claim-card-open-reduced-motion",
            cfg.scale,
            true,
            async () => {
              await pointAndClick(window, contradicted);
              await expect(window.getByTestId("claim-card")).toBeVisible();
            },
          );
          expect(reducedSample.layoutViolations, "reduced-motion layout animations").toEqual([]);
          expect(
            reducedSample.animations.filter((a) => a.properties.includes("transform")),
            "reduced-motion claim card must not animate transform",
          ).toEqual([]);
          await window.keyboard.press("Escape");
          await window.emulateMedia({ reducedMotion: "no-preference" });

          // 7. Idle animations & CPU at rest (after 3 seconds idle)
          await window.waitForTimeout(3_000);
          const idleAnimations = await window.evaluate(() =>
            document.getAnimations().map((a) => ({
              playState: a.playState,
              target: (a.effect as KeyframeEffect | null)?.target?.nodeName ?? "unknown",
              testId:
                ((a.effect as KeyframeEffect | null)?.target as HTMLElement | null)?.getAttribute?.(
                  "data-testid",
                ) ?? "",
            })),
          );
          const idleCpu = sampleIdleCpuPercent(app.process().pid!);
          recordMotion({
            moment: "idle-at-rest",
            scale: cfg.scale,
            idleAnimations,
            idleCpuPct: idleCpu.totalCpuPct,
            activePids: idleCpu.activePids,
          });
          expect(idleAnimations, "no animations may keep running at rest").toEqual([]);
        } finally {
          await app.close();
        }
      } finally {
        for (const f of [dataDir, sources, home, bin, out]) await removeDataFolder(f);
      }
    }
  });
});
