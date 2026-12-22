import { useEffect, useMemo, useRef, useState } from "react";
import type { Workbook } from "../../../core/documents/formats/grid";
import { shortDatePattern } from "../../../core/documents/formats/numberDisplay";
import {
  type ChartReadResult,
  readChartWithFallback,
} from "../../../core/documents/formats/officeChart";
import type { SheetDrawing } from "../../../core/documents/formats/sheetLayout";
import {
  createWorkbookCellIndex,
  createWorkbookChartResolver,
  MAX_CHART_PART_BYTES,
  type WorkedCellMap,
  type WorkedSheetCells,
  workbookColourContext,
} from "../../../core/documents/formats/xlsxChartSource";
import { openPackage, type ZipArchive } from "../../../core/documents/formats/zip";
import type { SheetWorked } from "./WorkedValues";

const EMPTY_RESULTS: ReadonlyMap<string, ChartReadResult> = new Map();

/** Converts `useWorkedValues` output into the per-sheet cell map `xlsxChartSource` reads. */
export function workedCellMapOf(
  worked: ReadonlyMap<string, SheetWorked> | null,
): WorkedCellMap | null {
  if (!worked || worked.size === 0) return null;
  const map = new Map<string, WorkedSheetCells>();
  for (const [sheet, data] of worked) {
    if (data.cells.size > 0 || data.numbers.size > 0 || data.notWorkedCells.size > 0) {
      map.set(sheet, {
        cells: data.cells,
        numbers: data.numbers,
        notWorked: data.notWorkedCells,
      });
    }
  }
  return map.size > 0 ? map : null;
}

/**
 * Lazily reads the active sheet's chart XML parts from the workbook ZIP archive and resolves
 * them against live cells + worked formula results (#2079). Keeps chart slots empty while worked
 * values are still loading for a workbook with unsaved formulas, stops immediately when the sheet
 * changes or the viewer closes, and caches XML per part across tab switches and refreshes.
 */
export function useSheetCharts(
  bytes: Uint8Array | undefined,
  workbook: Workbook,
  drawings: readonly SheetDrawing[] | undefined,
  worked: WorkedCellMap | null,
  workedLoading = false,
): ReadonlyMap<string, ChartReadResult> {
  const parts = useMemo(() => {
    if (!drawings || drawings.length === 0) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const d of drawings) {
      if (d.kind === "chart" && d.chartPart && !seen.has(d.chartPart)) {
        seen.add(d.chartPart);
        list.push(d.chartPart);
      }
    }
    return list;
  }, [drawings]);

  const zipRef = useRef<{ bytes: Uint8Array; zip: ZipArchive } | null>(null);
  const xmlCacheRef = useRef<{ bytes: Uint8Array; map: Map<string, string | null> } | null>(null);
  const [xmlVersion, setXmlVersion] = useState(0);

  useEffect(() => {
    if (!bytes || parts.length === 0) return;
    if (xmlCacheRef.current?.bytes !== bytes) {
      xmlCacheRef.current = { bytes, map: new Map() };
      zipRef.current = null;
    }
    const cache = xmlCacheRef.current.map;
    const missing = parts.filter((part) => !cache.has(part));
    if (missing.length === 0) return;

    let cancelled = false;
    const load = async () => {
      let zip = zipRef.current?.bytes === bytes ? zipRef.current.zip : null;
      if (!zip) {
        try {
          zip = openPackage(bytes);
          zipRef.current = { bytes, zip };
        } catch {
          for (const part of missing) cache.set(part, null);
          if (!cancelled) setXmlVersion((v) => v + 1);
          return;
        }
      }
      // Publish each chart as soon as its part finishes reading instead of waiting for the last one (#4925).
      for (const part of missing) {
        if (cancelled) return;
        let xml: string | null = null;
        try {
          if (zip.has(part)) {
            xml = (await zip.readText(part, MAX_CHART_PART_BYTES)) ?? null;
          }
        } catch {
          xml = null;
        }
        if (xmlCacheRef.current?.bytes !== bytes) return;
        cache.set(part, xml);
        if (!cancelled) setXmlVersion((v) => v + 1);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [bytes, parts]);

  const hasCharts = parts.length > 0;
  const hasUnsavedFormulas = useMemo(
    () =>
      workbook.sheets.some((sheet) =>
        sheet.layout ? sheet.layout.noValue.size > 0 : (sheet.formulas?.size ?? 0) > 0,
      ),
    [workbook],
  );
  const waitingForWorked = workedLoading && hasUnsavedFormulas;
  const cellIndex = useMemo(
    () => (hasCharts ? createWorkbookCellIndex(workbook) : null),
    [workbook, hasCharts],
  );
  const colourContext = useMemo(
    () => (hasCharts ? workbookColourContext(workbook.layout?.themeXml) : null),
    [workbook.layout?.themeXml, hasCharts],
  );
  const resolver = useMemo(
    () =>
      cellIndex && !waitingForWorked
        ? createWorkbookChartResolver(
            workbook,
            worked,
            cellIndex,
            shortDatePattern(navigator.language),
          )
        : null,
    [workbook, worked, cellIndex, waitingForWorked],
  );

  const resolvedCacheRef = useRef<{
    bytes: Uint8Array;
    resolver: ReturnType<typeof createWorkbookChartResolver>;
    colourContext: ReturnType<typeof workbookColourContext>;
    byPart: Map<string, { xml: string | null; result: ChartReadResult }>;
    lastMap: ReadonlyMap<string, ChartReadResult>;
  } | null>(null);

  return useMemo(() => {
    // Depend on xmlVersion so freshly read parts resolve immediately.
    void xmlVersion;
    if (!bytes || !resolver || !colourContext || parts.length === 0 || waitingForWorked) {
      return EMPTY_RESULTS;
    }
    const cache = xmlCacheRef.current?.bytes === bytes ? xmlCacheRef.current.map : null;
    if (!cache) return EMPTY_RESULTS;
    if (
      !resolvedCacheRef.current ||
      resolvedCacheRef.current.bytes !== bytes ||
      resolvedCacheRef.current.resolver !== resolver ||
      resolvedCacheRef.current.colourContext !== colourContext
    ) {
      resolvedCacheRef.current = {
        bytes,
        resolver,
        colourContext,
        byPart: new Map(),
        lastMap: EMPTY_RESULTS,
      };
    }
    const store = resolvedCacheRef.current;
    const resolved = new Map<string, ChartReadResult>();
    for (const part of parts) {
      if (!cache.has(part)) continue;
      const xml = cache.get(part) ?? null;
      const prior = store.byPart.get(part);
      if (prior && prior.xml === xml) {
        resolved.set(part, prior.result);
        continue;
      }
      let result: ChartReadResult;
      if (!xml) {
        result = {
          kind: "unsupported",
          title: null,
          chartType: null,
          reason: "no-data",
          source: null,
        };
      } else {
        try {
          result = readChartWithFallback(xml, colourContext, { resolver });
        } catch {
          result = {
            kind: "unsupported",
            title: null,
            chartType: null,
            reason: "no-data",
            source: null,
          };
        }
      }
      store.byPart.set(part, { xml, result });
      resolved.set(part, result);
    }
    if (resolved.size === 0) return EMPTY_RESULTS;
    if (resolved.size === store.lastMap.size) {
      let same = true;
      for (const [part, res] of resolved) {
        if (store.lastMap.get(part) !== res) {
          same = false;
          break;
        }
      }
      if (same) return store.lastMap;
    }
    store.lastMap = resolved;
    return resolved;
  }, [bytes, parts, resolver, colourContext, xmlVersion, waitingForWorked]);
}
