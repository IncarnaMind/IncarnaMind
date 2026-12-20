import type { Effect } from "../../api";
import { isRecord } from "../../errors";
import { AgentRefusedError, NotReachedError, whole } from "../refusals";
import { safeSlice } from "../resultBound";
import { type AgentAnalysed, pythonRuns } from "../workings";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import { READ_DOCUMENTS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNoteTold } from "./noteTold";
import type { createAccessScope } from "./scope";

export function createAccessAnalysis(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  noteToldMod: ReturnType<typeof createNoteTold>,
): Pick<AgentAccess, "runAnalysis"> & ThisType<AgentAccess> {
  const { call, deps, fitWhile, resultFits, t, workOut } = base;
  const { stoppedCall } = callFormatMod;
  const { stillReaching } = scopeMod;
  const { reachOf, workFor } = noteToldMod;
  return {
    runAnalysis(input, signal) {
      const runId = typeof input?.runId === "string" ? input.runId.trim() : "";
      const title = typeof input?.title === "string" ? input.title : runId;
      const effects: Effect[] =
        runId !== ""
          ? [READ_DOCUMENTS]
          : [READ_DOCUMENTS, { action: "execute", scope: { kind: "sandbox" } }];
      const pageReport = (id: string, full: string, offset: number): AgentAnalysed => {
        const start = Math.min(full.length, offset);
        const tail = full.length - start;
        const endFor = (chars: number) => {
          const raw = Math.min(full.length, start + chars);
          if (raw >= full.length) return full.length;
          const nl = full.lastIndexOf("\n", raw);
          const snapped = nl > start + Math.floor(chars * 0.75) ? nl + 1 : raw;
          const code = full.charCodeAt(snapped - 1);
          return snapped > start + 1 && code >= 0xd800 && code <= 0xdbff ? snapped - 1 : snapped;
        };
        return fitWhile(tail, (chars): AgentAnalysed => {
          const end = endFor(chars);
          const more = full.length - end;
          return {
            id,
            report: full.slice(start, end),
            offset: start,
            nextOffset: more > 0 ? end : null,
            ...(more > 0 && {
              left: t("agents.analysis.left", {
                count: more,
                total: full.length,
                runId: id,
                offset: end,
              }),
            }),
          };
        }).result;
      };
      return call("run_analysis", title, effects, async (pairing, hears) => {
        if (runId !== "") {
          const offset = whole(input?.offset, "offset", 0, Number.MAX_SAFE_INTEGER, 0);
          const stored = workOut.reportOf(runId, pairing.id, reachOf(pairing));
          if (!stored) throw new NotReachedError(t("agents.analysis.runNotFound"));
          return {
            result: pageReport(runId, stored.report, offset),
            count: 1,
            documentIds: [...stored.documentIds],
          };
        }
        if (!pythonRuns(deps.analysisRuntime)) {
          throw new AgentRefusedError("no-python", t("agents.problem.no-python"));
        }
        if (pairing.folderIds.length === 0) {
          throw new AgentRefusedError("no-folders", t("agents.problem.no-folders"));
        }
        const given = isRecord(input) ? input : {};
        const runSignal =
          signal && hears?.signal
            ? AbortSignal.any([signal, hears.signal])
            : (signal ?? hears?.signal ?? new AbortController().signal);
        const done = await workOut.analyse(
          given,
          workFor(pairing),
          runSignal,
          hears?.analysisPhase,
        );
        if (hears?.stopped()) throw stoppedCall(hears);
        // Worked out from what it read: none of it is given once the agent no longer reaches that.
        stillReaching(done.documentIds);
        const analysisReadMeta = {
          ...(done.codeReads && done.codeReads.length > 0 && { reads: done.codeReads }),
          ...(done.touchedDocuments && { touchedDocuments: true }),
        };
        if (resultFits(done.result)) {
          return { ...done, ...analysisReadMeta, count: done.result.id === null ? 0 : 1 };
        }
        const result: AgentAnalysed =
          done.result.id !== null
            ? pageReport(done.result.id, done.result.report, 0)
            : fitWhile(
                done.result.report.length,
                (chars): AgentAnalysed => ({
                  id: null,
                  report: `${safeSlice(done.result.report, chars)}…`,
                  left: t("agents.analysis.clipped", {
                    count: Math.max(1, done.result.report.length - chars),
                  }),
                }),
              ).result;
        return { ...done, ...analysisReadMeta, result, count: result.id === null ? 0 : 1 };
      });
    },
  };
}
