import { type CDPSession, expect, test } from "@playwright/test";
import { openFromAllByKey } from "../all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  isTraced,
  launchApp,
  newMind,
  removeDataFolder,
} from "../app";

async function heapClasses(cdp: CDPSession) {
  const chunks: string[] = [];
  const collect = ({ chunk }: { chunk: string }) => chunks.push(chunk);
  await cdp.send("HeapProfiler.collectGarbage");
  cdp.on("HeapProfiler.addHeapSnapshotChunk", collect);
  try {
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  } finally {
    cdp.off("HeapProfiler.addHeapSnapshotChunk", collect);
  }
  const snapshot = JSON.parse(chunks.join("")) as {
    snapshot: { meta: { node_fields: string[]; node_types: (string | string[])[] } };
    nodes: number[];
    strings: string[];
  };
  const fields = snapshot.snapshot.meta.node_fields;
  const types = snapshot.snapshot.meta.node_types[fields.indexOf("type")];
  if (!Array.isArray(types)) throw new Error("Heap snapshot has no node types");
  const totals = new Map<string, { count: number; bytes: number }>();
  for (let i = 0; i < snapshot.nodes.length; i += fields.length) {
    const type = types[snapshot.nodes[i + fields.indexOf("type")] ?? 0] ?? "unknown";
    const name = snapshot.strings[snapshot.nodes[i + fields.indexOf("name")] ?? 0] ?? "";
    const key = `${type}: ${name}`;
    const item = totals.get(key) ?? { count: 0, bytes: 0 };
    item.count++;
    item.bytes += snapshot.nodes[i + fields.indexOf("self_size")] ?? 0;
    totals.set(key, item);
  }
  return totals;
}

test("opening and closing a Note 200 times", async () => {
  test.setTimeout(30 * 60_000);
  const data = await createDataFolder();
  const { app, window } = await launchApp(data, { switches: ["--js-flags=--expose-gc"] });
  try {
    if (isTraced(window)) await window.context().tracing.stop();
    await dismissChatSetup(window);
    await newMind(window);
    await window.keyboard.type("The harbour opens at six every morning.");
    const id = await frontMind(window).getAttribute("data-mind-id");
    if (!id) throw new Error("The Note has no id");
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("HeapProfiler.enable");
    const cycle = async () => {
      await frontMind(window).click();
      await window.keyboard.press("ControlOrMeta+w");
      const start = performance.now();
      await openFromAllByKey(window, `mind:${id}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", id);
      return performance.now() - start;
    };
    for (let i = 0; i < 10; i++) await cycle();
    const before = await heapClasses(cdp);
    const times: number[] = [];
    for (let i = 0; i < 200; i++) times.push(await cycle());
    const after = await heapClasses(cdp);
    const growth = [...after]
      .map(([name, value]) => ({
        name,
        bytes: value.bytes - (before.get(name)?.bytes ?? 0),
        count: value.count - (before.get(name)?.count ?? 0),
      }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 30);
    console.log(`NOTE_HEAP ${JSON.stringify({ growth, times })}`);
    await cdp.detach();
  } finally {
    await app.close();
    await removeDataFolder(data);
  }
});
