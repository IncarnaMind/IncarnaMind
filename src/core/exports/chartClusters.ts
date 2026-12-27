import type {
  CitationFormatRequest,
  CitedWork,
  FormattedCitations,
  FormattedCluster,
} from "../api";

/**
 * Formats the clusters in order, each Chart's (`charted`, by index) apart from the text's, which
 * the style numbers and positions as the Note numbers its notes: a Chart takes no note, so it
 * must not turn the next note into "Ibid." or "(n 2)". The Charts' works follow the text's, so
 * the list still has them; each Chart's cluster also comes first in a request of its own, so its
 * caption names its sources in full, never "Ibid." (#2412).
 */
export async function formatChartsApart(
  format: (request: CitationFormatRequest) => Promise<FormattedCitations>,
  style: string,
  works: readonly CitedWork[][],
  charted: ReadonlySet<number>,
  eachStandsAlone = false,
): Promise<FormattedCitations> {
  const clustersOf = (each: readonly CitedWork[][]) =>
    each.map((cluster) => ({ works: [...cluster] }));
  const prose = works.filter((_, index) => !charted.has(index));
  const charts = works.filter((_, index) => charted.has(index));
  const text = await format({ style, clusters: clustersOf([...prose, ...charts]) });
  if (eachStandsAlone) {
    const clusters: FormattedCluster[] = [];
    for (const work of works) {
      const first = await format({ style, clusters: clustersOf([work]) });
      clusters.push(first.clusters[0] ?? { runs: [] });
    }
    return { ...text, clusters };
  }
  if (charts.length === 0) return text;
  const captions: FormattedCluster[] = [];
  for (const chart of charts) {
    const alone = await format({ style, clusters: clustersOf([chart, ...prose]) });
    captions.push(alone.clusters[0] ?? { runs: [] });
  }
  let inText = 0;
  let inChart = 0;
  const clusters = works.map((_, index) =>
    charted.has(index) ? captions[inChart++] : text.clusters[inText++],
  );
  return { ...text, clusters: clusters.map((each) => each ?? { runs: [] }) };
}
