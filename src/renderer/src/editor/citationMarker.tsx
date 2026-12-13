import type { CitationCheck, FormattedCluster, StyledRun } from "../../../core/api";
import type { MindFormatting } from "../citationFormatting";
import { CheckMarkIcon } from "../components/icons";
import type { ClusterPlace } from "./citationClusters";
import { StyledRunView } from "./StyledRuns";

/** How a Citation's marker reads in the Mind's citation style. */
export type StyledMarker =
  /** IncarnaMind's numbered chip: Numbered, or the style's form until it is formatted. */
  | { kind: "numbered" }
  /**
   * The style's in-text form, drawn by the cluster's first Citation; `raised` when the style
   * raises all of it (GB/T 7714's "[1]"), which the chip then does instead of its text.
   */
  | { kind: "runs"; runs: FormattedCluster["runs"]; raised: boolean }
  /** A note style: the note's number among the Mind's footnotes (`CitationNumbers`). */
  | { kind: "note" }
  /** A later Citation of a cluster its first one draws: nothing of its own to show. */
  | { kind: "joined" };

/**
 * Whether a Citation's numbered chip hides (#4155): the User keeps numbers off and its words open
 * its card (`pressable`). A check that needs a look keeps its chip: found, still checking and not
 * checked hide; not found, contradicted, needs re-check, can't check and unsupported show.
 */
export function chipHidden(chip: {
  numbersShown: boolean;
  pressable: boolean;
  styled: StyledMarker;
  check: CitationCheck;
  recheck: boolean;
}): boolean {
  return (
    !chip.numbersShown &&
    chip.pressable &&
    chip.styled.kind === "numbered" &&
    !chip.recheck &&
    (chip.check === "found" || chip.check === "checking" || chip.check === "not-checked")
  );
}

/**
 * What a Citation's marker shows: the style's form once its cluster is formatted as it is now
 * (the answer may be for clusters that have changed since), IncarnaMind's number until then.
 */
export function styledMarker(
  formatting: MindFormatting | undefined,
  place: ClusterPlace | null,
): StyledMarker {
  const formatted = formatting?.formatted;
  if (!formatting || !formatted || !place || formatted.form === "numbered") {
    return { kind: "numbered" };
  }
  if (formatted.style !== formatting.style) return { kind: "numbered" };
  const cluster = formatted.clusters[place.cluster];
  if (!cluster || formatting.signatures[place.cluster] !== place.signature) {
    return { kind: "numbered" };
  }
  if (place.member > 0) return { kind: "joined" };
  if (formatted.form === "note") return { kind: "note" };
  const raised =
    cluster.runs.length > 0 &&
    cluster.runs.every((run) => run.script === "sup" || run.text.trim() === "");
  return {
    kind: "runs",
    runs: raised ? cluster.runs.map(({ script: _, ...run }) => run) : cluster.runs,
    raised,
  };
}

/** In a note style, the note a Citation's cluster is written as, once it is formatted. */
export function noteOf(
  formatting: MindFormatting | undefined,
  place: ClusterPlace | null,
): StyledRun[] | null {
  const formatted = formatting?.formatted;
  if (!formatted || !place || formatted.form !== "note") return null;
  if (formatting.signatures[place.cluster] !== place.signature) return null;
  return (formatted.clusters[place.cluster]?.runs ?? []).map(({ work: _, ...run }) => run);
}

/** Which of a cluster's works the element is part of; its own place for its affixes. */
export function workAt(target: EventTarget | null, place: ClusterPlace | null): number | null {
  if (!place || !(target instanceof Element)) return null;
  const work = target.closest<HTMLElement>("[data-work]")?.dataset.work;
  return work === undefined ? place.member : Number(work);
}

/**
 * A cluster in the style's words, each work's words in its own Citation's colours and, when
 * its quote isn't found, with its mark (not found turns amber), and no links: a click here
 * opens the Citation, not an address.
 */
export function ClusterRuns({
  runs,
  checks,
}: {
  runs: FormattedCluster["runs"];
  /** Each member's check, by its place in the cluster. */
  checks: readonly CitationCheck[];
}) {
  let marked: number | undefined;
  return runs.map(({ work, link: _, ...run }, index) => {
    const check = work === undefined ? undefined : checks[work];
    const first = work !== undefined && work !== marked;
    if (work !== undefined) marked = work;
    return (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity but their place.
        key={index}
        data-work={work}
        data-check={check}
        className="citation-run"
      >
        {first && check !== undefined && check !== "found" && (
          <CheckMarkIcon check={check} className="citation-run-icon" />
        )}
        <StyledRunView run={run} />
      </span>
    );
  });
}
