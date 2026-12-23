import { deflateSync } from "node:zlib";

/**
 * A one-page PDF laid out as Chromium writes one: compressed streams, its font's text in a
 * ToUnicode map, one cross-reference table. Its page draws the codes in `drawn`.
 */
export function chromiumLikePdf(cmapBody: string, drawn: string, font = "Helvetica"): Uint8Array {
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<00> <FF>
endcodespacerange
${cmapBody}endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
  const stream = (data: Buffer) => [
    Buffer.from(`<</Filter /FlateDecode\n/Length ${data.length}>> stream\n`, "latin1"),
    data,
    Buffer.from("\nendstream", "latin1"),
  ];
  const objects: Buffer[][] = [
    [Buffer.from("<</Type /Catalog /Pages 2 0 R>>")],
    [Buffer.from("<</Type /Pages /Kids [3 0 R] /Count 1>>")],
    [
      Buffer.from(
        "<</Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>",
      ),
    ],
    stream(deflateSync(Buffer.from(`BT /F1 24 Tf 20 100 Td (${drawn}) Tj ET`, "latin1"))),
    [Buffer.from(`<</Type /Font /Subtype /Type1 /BaseFont /${font} /ToUnicode 6 0 R>>`)],
    stream(deflateSync(Buffer.from(cmap, "latin1"))),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = parts[0]?.length ?? 0;
  objects.forEach((body, index) => {
    offsets.push(length);
    const object = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      ...body,
      Buffer.from("\nendobj\n"),
    ]);
    parts.push(object);
    length += object.length;
  });
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f\r",
    ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n\r`),
    "trailer",
    `<</Size ${objects.length + 1}\n/Root 1 0 R>>`,
    "startxref",
    String(length),
    "%%EOF",
  ].join("\n");
  parts.push(Buffer.from(xref));
  return new Uint8Array(Buffer.concat(parts));
}

/** A page of `text` in a font by its name, each character as its own code point says, radicals included. */
export function chinesePdf(text: string, font: string): Uint8Array {
  const chars = [...new Set(text)];
  const code = (char: string) => (0x41 + chars.indexOf(char)).toString(16).toUpperCase();
  const point = (char: string) => char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");
  return chromiumLikePdf(
    `${chars.length} beginbfchar\n${chars.map((char) => `<${code(char)}> <${point(char)}>\n`).join("")}endbfchar\n`,
    [...text]
      .map((char) => `\\${Number.parseInt(code(char), 16).toString(8).padStart(3, "0")}`)
      .join(""),
    font,
  );
}
