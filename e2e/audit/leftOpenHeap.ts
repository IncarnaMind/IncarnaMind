import { readFileSync, rmSync } from "node:fs";

/** What a V8 heap snapshot holds by kind and name, and how each kept object is reached. */
export interface Heap {
  counts: Map<string, { count: number; bytes: number }>;
  /** Up to `limit` ways from the roots to objects of this name newer than `newerThan`. */
  paths(name: string, newerThan: number, limit: number): string[];
  maxId: number;
  totalBytes: number;
}

interface Snapshot {
  snapshot: {
    meta: {
      node_fields: string[];
      node_types: [string[], ...unknown[]];
      edge_fields: string[];
      edge_types: [string[], ...unknown[]];
    };
    node_count: number;
    edge_count: number;
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}

export function readHeap(path: string): Heap {
  const { snapshot, nodes, edges, strings } = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
  rmSync(path, { force: true });
  const { node_fields: nf, edge_fields: ef, node_types: nt, edge_types: et } = snapshot.meta;
  const N = nf.length;
  const E = ef.length;
  const [type, name, id, size, edgeCount] = [
    nf.indexOf("type"),
    nf.indexOf("name"),
    nf.indexOf("id"),
    nf.indexOf("self_size"),
    nf.indexOf("edge_count"),
  ] as [number, number, number, number, number];
  const [eType, eName, eTo] = [
    ef.indexOf("type"),
    ef.indexOf("name_or_index"),
    ef.indexOf("to_node"),
  ] as [number, number, number];
  const nodeTypes = nt[0];
  const edgeTypes = et[0];
  const total = nodes.length / N;
  const label = (index: number) => {
    const kind = nodeTypes[nodes[index * N + type] as number] ?? "?";
    if (kind === "string" || kind === "concatenated string" || kind === "sliced string")
      return "(string)";
    if (kind === "number" || kind === "bigint" || kind === "code" || kind === "hidden")
      return `(${kind})`;
    const words = strings[nodes[index * N + name] as number] ?? "";
    return `${kind}:${words.length > 80 ? `${words.slice(0, 80)}…` : words}`;
  };
  const counts: Heap["counts"] = new Map();
  const starts = new Uint32Array(total + 1);
  let at = 0;
  let maxId = 0;
  let totalBytes = 0;
  for (let index = 0; index < total; index++) {
    starts[index] = at;
    at += nodes[index * N + edgeCount] as number;
    const bytes = nodes[index * N + size] as number;
    totalBytes += bytes;
    maxId = Math.max(maxId, nodes[index * N + id] as number);
    const key = label(index);
    const entry = counts.get(key) ?? { count: 0, bytes: 0 };
    entry.count++;
    entry.bytes += bytes;
    counts.set(key, entry);
  }
  starts[total] = at;
  let parents: Int32Array | undefined;
  let via: Int32Array | undefined;
  const reach = () => {
    if (parents && via) return { parents, via };
    parents = new Int32Array(total).fill(-1);
    via = new Int32Array(total).fill(-1);
    const queue = new Uint32Array(total);
    let head = 0;
    let tail = 0;
    queue[tail++] = 0;
    parents[0] = 0;
    while (head < tail) {
      const from = queue[head++] as number;
      for (let edge = starts[from] as number; edge < (starts[from + 1] as number); edge++) {
        const kind = edgeTypes[edges[edge * E + eType] as number];
        if (kind === "weak") continue;
        const to = (edges[edge * E + eTo] as number) / N;
        if (parents[to] !== -1) continue;
        parents[to] = from;
        via[to] = edge;
        queue[tail++] = to;
      }
    }
    return { parents, via };
  };
  return {
    counts,
    maxId,
    totalBytes,
    paths(wanted, newerThan, limit) {
      const { parents: up, via: by } = reach();
      const found: string[] = [];
      for (let index = total - 1; index > 0 && found.length < limit; index--) {
        if (label(index) !== wanted || (nodes[index * N + id] as number) <= newerThan) continue;
        const steps: string[] = [];
        let node = index;
        for (let depth = 0; depth < 24 && node > 0 && up[node] !== -1; depth++) {
          const edge = by[node] as number;
          const kind = edgeTypes[edges[edge * E + eType] as number];
          const raw = edges[edge * E + eName] as number;
          const called = kind === "element" || kind === "hidden" ? `[${raw}]` : strings[raw];
          node = up[node] as number;
          steps.push(`${label(node).replace(/^object:|^closure:/, "")}.${called}`);
        }
        found.push(steps.join(" < "));
      }
      return found;
    },
  };
}

/** Names that gained at least `least` objects between two snapshots, most bytes first. */
export function grown(before: Heap, after: Heap, least: number, limit = 14) {
  const rows: { name: string; more: number; bytes: number }[] = [];
  for (const [name, now] of after.counts) {
    const was = before.counts.get(name) ?? { count: 0, bytes: 0 };
    const more = now.count - was.count;
    const bytes = now.bytes - was.bytes;
    if (more >= least || bytes > 200_000) rows.push({ name, more, bytes });
  }
  return rows.sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}
