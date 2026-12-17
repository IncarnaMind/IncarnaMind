import { expect, test } from "vitest";
import { escapeRegExp, escapeXml, escapeXmlForWord } from "../../src/shared/escaping";

test("XML escapes the four shared characters while Word alone removes invalid controls", () => {
  const input = `a&<>"'\u0000\u0008\t\n\r\u000b\u001f\ufffe\uffff中`;
  expect(escapeXml(input)).toBe(
    `a&amp;&lt;&gt;&quot;'\u0000\u0008\t\n\r\u000b\u001f\ufffe\uffff中`,
  );
  expect(escapeXmlForWord(input)).toBe(`a&amp;&lt;&gt;&quot;'\t\n\r中`);
  const controls = Array.from({ length: 32 }, (_, index) => String.fromCharCode(index))
    .filter((char) => !"\t\n\r".includes(char))
    .join("");
  const invalid = `${controls}\ufffe\uffff`;
  expect(escapeXml(invalid)).toBe(invalid);
  expect(escapeXmlForWord(invalid)).toBe("");
});

test("regular-expression escaping treats every metacharacter literally", () => {
  const input = `a.*+?^\${}()|[x]\\/- 中\n`;
  expect(escapeRegExp(input)).toBe("a\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[x\\]\\\\/- 中\n");
  expect(new RegExp(`^${escapeRegExp(input)}$`).test(input)).toBe(true);
});
