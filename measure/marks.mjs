// Marks every control in a .tsx source with its place, and lists them.
import { parse } from "@babel/parser";
const NATIVE = new Set(["button", "input", "select", "textarea", "a", "summary"]);
const ROLES = /^(button|menuitem.*|tab|switch|option|checkbox|radio|treeitem|slider|separator|link|combobox|textbox|gridcell|row)$/;
const SKIP = /^(Fragment|React\.Fragment|Suspense|StrictMode)$|\.Provider$/;
const PASSIVE = /^on(Focus|Blur|Load|Error|Scroll|Toggle|Animation|Transition|Pointer(Enter|Leave|Move|Up|Cancel|Over|Out)|Mouse(Enter|Leave|Move|Over|Out|Up)|Composition|LostPointer|GotPointer|DragOver|DragLeave|DragEnter|DragEnd|Wheel|KeyUp|Cancel|Close|Playing|Ended|TimeUpdate)/;
export function marks(code, rel) {
  const tree = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const found = [];
  const src = (node) => code.slice(node.start, node.end);
  const visit = (node, component, element) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "FunctionDeclaration" && node.id && /^[A-Z]/.test(node.id.name)) component = node.id.name;
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && /^[A-Z]\w*[a-z]/.test(node.id.name)) component = node.id.name;
    if (node.type === "JSXElement") element = node;
    if (node.type === "JSXOpeningElement") {
      const tag = src(node.name);
      const attrs = {};
      let spread = false;
      for (const each of node.attributes) {
        if (each.type === "JSXSpreadAttribute") spread = true;
        else attrs[src(each.name)] = each.value ? src(each.value) : "true";
      }
      const handlers = Object.keys(attrs).filter((name) => /^on[A-Z]/.test(name) && !PASSIVE.test(name));
      const intrinsic = /^[a-z]/.test(tag) && !tag.includes(".");
      const role = (attrs.role ?? "").replace(/["{}]/g, "");
      const wanted = intrinsic
        ? NATIVE.has(tag) || ROLES.test(role) || handlers.length > 0
        : !SKIP.test(tag) && Object.keys(attrs).some((name) => /^on[A-Z]/.test(name));
      if (wanted) {
        const id = `${rel}:${node.loc.start.line}:${node.loc.start.column + 1}`;
        const text = element.children.map(src).join(" ");
        const keys = [...`${Object.values(attrs).join(" ")} ${text}`.matchAll(/["']([a-z][\w-]*(?:\.[\w-]+)+)["']/g)].map(([, key]) => key);
        found.push({ id, tag, intrinsic, role, handlers, spread, component, testid: attrs["data-testid"] ?? attrs.testId ?? null, keys: [...new Set(keys)].slice(0, 5), attrs, at: node.end - (node.selfClosing ? 2 : 1) });
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "loc" || key.endsWith("Comments")) continue;
      const value = node[key];
      if (Array.isArray(value)) for (const each of value) visit(each, component, element);
      else if (value && typeof value === "object") visit(value, component, element);
    }
  };
  visit(tree.program, "", null);
  return found;
}
export function marked(code, rel) {
  let out = code;
  for (const { id, at } of marks(code, rel).sort((a, b) => b.at - a.at)) out = `${out.slice(0, at)} data-ctl="${id}"${out.slice(at)}`;
  return out;
}
