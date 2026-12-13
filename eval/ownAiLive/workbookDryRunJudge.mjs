// Deterministic dry-run judge for the `workbook-check` live-eval shape (#4232).
// Reads only the Passages handed back by IncarnaMind's real MCP tools (`check_mind_yourself`
// and `search`), never ground-truth files, and returns real `report_check` verdicts.

const HANDLE_RE = /\[:\d+\.\d+[a-z]{2}\]/g;

export function extractWorkbookHandles(passages, preferredRefs) {
  const map = new Map();
  const list = Array.isArray(passages) ? passages : [];
  list.forEach((passage, index) => {
    if (typeof passage?.text !== "string") return;
    const key = passage.ref ?? passage.passageId ?? `idx-${index}`;
    map.set(key, passage);
  });
  const ordered =
    Array.isArray(preferredRefs) && preferredRefs.length > 0
      ? preferredRefs.map((ref) => map.get(ref)).filter(Boolean)
      : [...map.values()];
  const selected = ordered.length > 0 ? ordered : [...map.values()];
  const entries = [];
  for (const passage of selected) {
    const text = String(passage.text ?? "");
    const matches = [...text.matchAll(HANDLE_RE)];
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i];
      const handle = m[0];
      const start = (m.index ?? 0) + handle.length;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
      const line = (text.slice(start, end).split(/\r?\n/)[0] ?? "").replace(/\s+/g, " ").trim();
      if (line) entries.push({ handle, line });
    }
  }
  return entries;
}

function metricValueOnLine(column, line) {
  const col = String(column ?? "").toLowerCase();
  if (col.includes("revenue") || col.includes("营收")) {
    const m =
      line.match(/revenue was \$?(\d+(?:\.\d+)?) million/i) ??
      line.match(/营收为(\d+(?:\.\d+)?)百万美元/);
    return m ? Number(m[1]) : null;
  }
  if (col.includes("cargo") || col.includes("货运")) {
    const m =
      line.match(/cargo throughput was (\d+(?:\.\d+)?) thousand metric tons/i) ??
      line.match(/货运量为(\d+(?:\.\d+)?)千吨/);
    return m ? Number(m[1]) : null;
  }
  if (col.includes("berth") || col.includes("泊位")) {
    const m =
      line.match(/active berths numbered (\d+(?:\.\d+)?)/i) ?? line.match(/在用泊位为(\d+(?:\.\d+)?)个/);
    return m ? Number(m[1]) : null;
  }
  if (col.includes("crew") || col.includes("船员") || col.includes("配员")) {
    const m =
      line.match(/assigned crew totaled (\d+(?:\.\d+)?)/i) ?? line.match(/配员为(\d+(?:\.\d+)?)人/);
    return m ? Number(m[1]) : null;
  }
  return null;
}

const isLedgerLine = (line) =>
  /revenue was|cargo throughput|active berths|assigned crew|营收为|货运量为|在用泊位|配员为/i.test(line);

function cacheAllTerminalEntries(entries, rowCache) {
  for (const e of entries) {
    if (!isLedgerLine(e.line)) continue;
    const m = e.line.match(/T\d{3}/);
    if (m && !rowCache.has(m[0])) rowCache.set(m[0], e);
  }
}

export async function judgeWorkbookCell(
  sentence,
  batchPassages,
  rowCache,
  searchFn,
  readPassageFn,
) {
  if (!sentence.cell) {
    return { n: sentence.n, verdict: "nothing to check" };
  }
  const row = String(sentence.row ?? "");
  const zh = /[\u4e00-\u9fff]/.test(`${row} ${sentence.column ?? ""}`);
  const codeMatch = row.match(/T\d{3}/);
  const code = codeMatch ? codeMatch[0] : row.trim();

  let entry = rowCache.get(code) ?? null;
  if (!entry) {
    const fromBatch = extractWorkbookHandles(batchPassages, sentence.passages);
    cacheAllTerminalEntries(fromBatch, rowCache);
    entry = rowCache.get(code) ?? fromBatch.find((e) => e.line.includes(code) && isLedgerLine(e.line)) ?? null;
    if (!entry) {
      const fromAll = extractWorkbookHandles(batchPassages, []);
      cacheAllTerminalEntries(fromAll, rowCache);
      entry = rowCache.get(code) ?? fromAll.find((e) => e.line.includes(code) && isLedgerLine(e.line)) ?? null;
    }
    if (!entry && searchFn) {
      const found = await searchFn(code);
      const searchPassages = Array.isArray(found?.passages) ? found.passages : [];
      const fromSearch = extractWorkbookHandles(searchPassages, []);
      cacheAllTerminalEntries(fromSearch, rowCache);
      entry = rowCache.get(code) ?? fromSearch.find((e) => e.line.includes(code) && isLedgerLine(e.line)) ?? null;
      if (!entry && readPassageFn) {
        const ledgerPassages = searchPassages.filter(
          (p) => typeof p?.passageId === "string" && !/\.xlsx$/i.test(String(p.document ?? "")),
        );
        for (const p of ledgerPassages.slice(0, 3)) {
          const read = await readPassageFn(p.passageId);
          const fromRead = extractWorkbookHandles(read?.passages ?? [], []);
          cacheAllTerminalEntries(fromRead, rowCache);
          entry = rowCache.get(code) ?? fromRead.find((e) => e.line.includes(code) && isLedgerLine(e.line)) ?? null;
          if (entry) break;
        }
      }
    }
    if (entry) rowCache.set(code, entry);
  }

  if (!entry) {
    return {
      n: sentence.n,
      verdict: "not found",
      explanation: zh ? "共享文档未提及该码头。" : "No shared Document mentions this terminal.",
    };
  }

  const docVal = metricValueOnLine(sentence.column, entry.line);
  if (docVal === null) {
    return {
      n: sentence.n,
      verdict: "not found",
      explanation: zh ? "共享文档未提供该项指标数值。" : "The shared Document omits this metric.",
    };
  }

  const cellVal = Number(String(sentence.text ?? "").replace(/,/g, ""));
  if (Number.isFinite(cellVal) && Math.abs(cellVal - docVal) < 1e-6) {
    return {
      n: sentence.n,
      verdict: "supported",
      cites: [entry.handle],
      explanation: zh ? "与台账一致。" : "Matches the regional ledger.",
    };
  }

  return {
    n: sentence.n,
    verdict: "contradicted",
    cites: [entry.handle],
    otherwise: [entry.handle],
    explanation: zh
      ? `文档写的是：${entry.line}`
      : `The Document states: ${entry.line}`,
  };
}
