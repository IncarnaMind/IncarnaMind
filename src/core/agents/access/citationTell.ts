import type { AgentCanvasPublished } from "../canvases";
import { holdPictures, NOTE_PICTURE_LIMITS, readPictures } from "../pictures";
import type { NoteVisuals, VisualRefused } from "../visuals";
import type { AccessStage1 } from "./base";
import type { VisualLeftOut } from "./noteTypes";
import type { AgentCanvasTold, AgentCheckedCitation, AgentToldCitations } from "./readTypes";
import { brief, joinLeft, needsLook } from "./text";

export type WrittenTarget =
  | { kind: "note"; id: string }
  | { kind: "canvas"; id: string }
  | { kind: "word"; mindId: string | null };

export function createCitationTell(base: AccessStage1) {
  const { deps, fitWhile, grant, pictureLimit, resultFits, t } = base;
  const reasonOf = (left: VisualRefused) =>
    left.kind === "picture"
      ? t(
          `agents.picture.refused.${left.why}`,
          left.why === "too-many" ? { max: NOTE_PICTURE_LIMITS.pictures } : pictureLimit,
        )
      : t(`agents.chart.refused.${left.why}`);
  /** The pictures `texts` name, read for this call, and how its Blocks put them and its charts in place (#3413). */
  const visualsFor = async (texts: readonly string[]): Promise<NoteVisuals> => ({
    pictures: await readPictures(
      texts.flatMap((each) => holdPictures(each).pictures),
      // A run IncarnaMind started reads no file by its path, a picture's included (ADR-0034).
      grant ? undefined : deps.readNamed,
      deps.pictures,
    ),
    language: deps.language(),
    notFound: t("agents.answer.notFound"),
    line: (left) =>
      left.kind === "chart"
        ? t("agents.chart.notDrawn", { reason: reasonOf(left) })
        : left.name === ""
          ? t("agents.picture.notAdded", { reason: reasonOf(left) })
          : t("agents.picture.notAddedNamed", { name: left.name, reason: reasonOf(left) }),
    newId: deps.newId,
  });
  const leftOut = (refused: readonly VisualRefused[]): VisualLeftOut[] =>
    refused.map((each) => ({ item: each.item, reason: reasonOf(each) }));
  /** Whatever of `citations` from `from` fits beside the rest of `build`'s result, then the line for the rest. */
  const listWhileFits = <R extends object>(
    citations: readonly AgentCheckedCitation[],
    from: number,
    leftLine: (count: number, next: number) => string,
    build: (listed: AgentCheckedCitation[], left: string | undefined) => R,
  ): R =>
    fitWhile(Math.max(0, citations.length - from), (count) => {
      const next = from + count;
      return build(
        citations.slice(from, next),
        next < citations.length ? leftLine(citations.length - next, next) : undefined,
      );
    }).result;
  const writtenLeft = (target: WrittenTarget) => (count: number, next: number) => {
    if (target.kind === "word" && target.mindId === null) {
      return t(count === 1 ? "agents.written.leftDraft.one" : "agents.written.leftDraft.other", {
        count,
      });
    }
    const id = target.kind === "word" ? (target.mindId ?? "") : target.id;
    return target.kind === "canvas"
      ? t(count === 1 ? "agents.written.leftCanvas.one" : "agents.written.leftCanvas.other", {
          count,
          written: id,
          from: next,
        })
      : t(count === 1 ? "agents.written.left.one" : "agents.written.left.other", {
          count,
          written: id,
          from: next,
        });
  };
  const refusedLeftLine = (target: WrittenTarget, omitted: number) => {
    if (omitted <= 0) return undefined;
    if (target.kind === "note") {
      return t(
        omitted === 1 ? "agents.write.refusedLeftNote.one" : "agents.write.refusedLeftNote.other",
        { count: omitted, mindId: target.id },
      );
    }
    if (target.kind === "canvas") {
      return t(
        omitted === 1
          ? "agents.write.refusedLeftCanvas.one"
          : "agents.write.refusedLeftCanvas.other",
        { count: omitted, canvasId: target.id },
      );
    }
    return target.mindId !== null
      ? t(
          omitted === 1 ? "agents.write.refusedLeftNote.one" : "agents.write.refusedLeftNote.other",
          { count: omitted, mindId: target.mindId },
        )
      : t(omitted === 1 ? "agents.write.refusedLeft.one" : "agents.write.refusedLeft.other", {
          count: omitted,
        });
  };
  const unattachedLeftLine = (target: WrittenTarget, count: number) => {
    if (count <= 0) return undefined;
    const mindId =
      target.kind === "note" ? target.id : target.kind === "word" ? target.mindId : null;
    return mindId !== null
      ? t(
          count === 1 ? "agents.written.unattachedNote.one" : "agents.written.unattachedNote.other",
          {
            count,
            mindId,
          },
        )
      : t(count === 1 ? "agents.written.leftDraft.one" : "agents.written.leftDraft.other", {
          count,
        });
  };
  /**
   * What a write says of its Citations: the found ones counted, and each that needs a look listed
   * in order, short, while the result fits; `target` names where to read any that didn't fit.
   * For Notes/Word files, only Citations stored in the Note point to `check_citations({ written })`;
   * unattached ones (stripped inline quotes or unknown tokens) point truthfully to `read_mind` / draft.
   */
  const tellCitations = <R extends object, Refused = VisualLeftOut>(
    target: WrittenTarget,
    citations: readonly AgentCheckedCitation[],
    refused: readonly Refused[],
    build: (told: AgentToldCitations, keptRefused: Refused[]) => R,
    extraLeft?: string,
  ): R => {
    const needing = citations.filter(needsLook).map(brief);
    const found = citations.length - needing.length;
    const allStored = target.kind === "canvas";
    const isStored = (each: AgentCheckedCitation) =>
      allStored || (each.check !== "unknown" && each.check !== "found" && each.text === undefined);
    const citeLeftFor = (listedCount: number): string | undefined => {
      if (listedCount >= needing.length) return undefined;
      const shownStored = allStored
        ? listedCount
        : needing.slice(0, listedCount).filter(isStored).length;
      const omitted = needing.slice(listedCount);
      const storedRemaining = allStored ? omitted.length : omitted.filter(isStored).length;
      const unattachedRemaining = omitted.length - storedRemaining;
      return joinLeft(
        storedRemaining > 0 ? writtenLeft(target)(storedRemaining, shownStored) : undefined,
        unattachedLeftLine(target, unattachedRemaining),
      );
    };
    const withAll = (listed: AgentCheckedCitation[], keptRefused: Refused[], citeLeft?: string) => {
      const left = joinLeft(
        extraLeft,
        citeLeft,
        refusedLeftLine(target, refused.length - keptRefused.length),
      );
      return build({ citations: listed, found, ...(left !== undefined && { left }) }, keptRefused);
    };
    const minCitations = Math.min(needing.length, 5);
    const keptRefusedCount = resultFits(withAll(needing.slice(0, minCitations), [...refused]))
      ? refused.length
      : fitWhile(refused.length, (r) =>
          withAll(needing.slice(0, minCitations), refused.slice(0, r), citeLeftFor(minCitations)),
        ).count;
    const keptRefused = refused.slice(0, keptRefusedCount);
    const { result: fittedResult } = fitWhile(needing.length, (n) =>
      withAll(needing.slice(0, n), keptRefused, citeLeftFor(n)),
    );
    let result = fittedResult;
    if (!resultFits(result)) {
      const citeLeft = citeLeftFor(0);
      result = fitWhile(keptRefused.length, (r) =>
        withAll([], keptRefused.slice(0, r), citeLeft),
      ).result;
    }
    return result;
  };
  /** A Canvas's Citations as a write tells them: one IncarnaMind never gave this agent is listed. */
  const tellCanvas = (published: AgentCanvasPublished): AgentCanvasTold =>
    tellCitations(
      { kind: "canvas", id: published.canvasId },
      published.citations.map(
        (each): AgentCheckedCitation => ({
          cite: each.cite,
          check: each.found ? "found" : "unknown",
          document: null,
          location: null,
          quote: null,
          changed: false,
        }),
      ),
      published.refused,
      ({ citations, ...told }, keptRefused) => ({
        ...published,
        citations: citations.map((each) => ({ cite: each.cite, found: false })),
        refused: keptRefused,
        ...told,
      }),
    );
  return {
    reasonOf,
    visualsFor,
    leftOut,
    listWhileFits,
    writtenLeft,
    refusedLeftLine,
    unattachedLeftLine,
    tellCitations,
    tellCanvas,
  };
}
