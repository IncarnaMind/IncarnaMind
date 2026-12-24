import { appendFileSync } from "node:fs";
type Any = any;
const dir = process.env.INCARNAMIND_CTL;
const told = new Set<string>();
const say = (entry: Any) => {
  const line = JSON.stringify(entry);
  if (!dir || told.has(line)) return;
  told.add(line);
  appendFileSync(`${dir}/main-${process.pid}.jsonl`, `${line}\n`);
};
export const heard = (what: string, id: string) => say({ what: "native", where: what, id, pressed: true });
export function watched(template: Any[], where: string): Any[] {
  return template.map((item) => {
    if (item.type === "separator") return item;
    if (item.submenu) return { ...item, submenu: watched(item.submenu, `${where}/${item.role ?? ""}${item.label}`) };
    const id = item.id ?? item.role ?? item.label;
    say({ what: "native", where, id, label: item.label, pressed: false });
    if (!item.click) return item;
    return { ...item, click: (...args: Any[]) => { heard(where, id); return item.click(...args); } };
  });
}
