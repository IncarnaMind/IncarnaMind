type Any = any;
const page = location.pathname.split("/").pop() ?? "";
const w = window as Any;
const queue: Any[] = [];
const said = new Set<string>();
const send = (entry: Any) => {
  const key = JSON.stringify(entry);
  if (said.has(key)) return;
  said.add(key);
  queue.push({ ...entry, page });
  flush();
};
const flush = () => {
  if (typeof w.ctlRecord !== "function") return;
  while (queue.length > 0) void w.ctlRecord(JSON.stringify(queue.shift())).catch(() => undefined);
};
const fiberOf = (el: Element) => {
  for (const key in el) if (key.startsWith("__reactFiber$")) return (el as Any)[key];
  return null;
};
const chainOf = (el: Element): string[] => {
  const chain: string[] = [];
  const own = el.getAttribute("data-ctl");
  if (own) chain.push(own);
  for (let fiber = fiberOf(el); fiber && chain.length < 10; fiber = fiber.return) {
    const mark = fiber.memoizedProps?.["data-ctl"];
    if (typeof mark === "string" && !chain.includes(mark)) chain.push(mark);
  }
  return chain;
};
const nameOf = (el: Element) =>
  (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48);
const testidOf = (el: Element) => el.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
const told = (el: Element) => ({
  chain: chainOf(el),
  testid: testidOf(el),
  key: el.closest("[data-key]")?.getAttribute("data-key") ?? el.closest("[data-command]")?.getAttribute("data-command") ?? null,
});
let last: Any = null;
const heard = (event: Event) => {
  const from = event.composedPath()[0];
  if (!(from instanceof Element)) return;
  if (event instanceof KeyboardEvent) {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (plain && event.key.length === 1 && event.key !== " ") return;
  }
  const el = from.closest("[data-ctl], button, a, input, select, textarea, [role]") ?? from;
  const how = event instanceof KeyboardEvent
    ? `key ${event.ctrlKey ? "Ctrl+" : ""}${event.metaKey ? "Meta+" : ""}${event.altKey ? "Alt+" : ""}${event.shiftKey ? "Shift+" : ""}${event.key}`
    : event.type;
  last = { how, at: performance.now(), testid: testidOf(el), menu: el.closest('[role="menu"]') !== null, palette: el.closest('[data-surface="palette"], [data-testid="palette"]') !== null };
  send({ what: "press", how, trusted: event.isTrusted, name: nameOf(el), ...told(el) });
};
for (const type of ["pointerdown", "click", "dblclick", "contextmenu", "keydown", "input", "change", "drop", "dragstart"])
  window.addEventListener(type, heard, { capture: true, passive: true });
w.ctlCommand = (id: string, ctx: Any) => {
  const recent = last && performance.now() - last.at < 1500 ? last : null;
  send({ what: "command", id, surface: ctx?.surface ?? null, kind: ctx?.focus?.kind ?? ctx?.selection?.[0]?.kind ?? null, via: recent ? (recent.palette ? "palette" : recent.how.startsWith("key") ? recent.how : recent.menu ? "menu" : "button") : "app", testid: recent?.testid ?? null });
};
w.ctlRegistry = (registry: Any) => send({ what: "registry", registry });
const looked = new WeakSet<Element>();
const look = () => {
  flush();
  for (const el of document.querySelectorAll("[data-ctl]")) {
    if (looked.has(el) || !el.checkVisibility()) continue;
    looked.add(el);
    send({ what: "seen", ...told(el) });
  }
};
setInterval(look, 700);
