/** A dropped .url or .webloc file is its link dropped (#5152). */
import { expect, test } from "vitest";
import { linkFilesOf } from "../../src/renderer/src/linkFiles";

const ADDRESS = "https://www.kestrelbay.example/fares?year=2025&area=north";
const URL_FILE = `[{000214A0-0000-0000-C000-000000000046}]\r\nProp3=19,11\r\n[InternetShortcut]\r\nIDList=\r\nURL=${ADDRESS}\r\n`;
const WEBLOC = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n\t<key>URL</key>\n\t<string>${ADDRESS.replace("&", "&amp;")}</string>\n</dict></plist>`;
const binaryWebloc = (address: string) => {
  const long = address.length > 14;
  return new Uint8Array([
    ...Buffer.from("bplist00"),
    0xd1,
    0x01,
    0x02,
    0x53,
    ...Buffer.from("URL"),
    ...(long ? [0x5f, 0x10, address.length] : [0x50 | address.length]),
    ...Buffer.from(address),
    // The table after it starts with a letter's byte: the length ends the address, not a space.
    0x61,
    0x08,
    0x0b,
  ]);
};

test("a link file gives its address; every other file is left to be added", async () => {
  const report = new File(["%PDF-1.7"], "Report.pdf");
  const notLink = new File(["[InternetShortcut]\nURL=file:///C:/notes.txt"], "Notes.url");
  const { addresses, rest } = await linkFilesOf([
    new File([URL_FILE], "票价.url"),
    report,
    new File([WEBLOC], "Fares.webloc"),
    new File([binaryWebloc(ADDRESS)], "Fares 2.webloc"),
    new File([binaryWebloc("http://a.co/b")], "Short.WEBLOC"),
    notLink,
  ]);
  expect(addresses).toEqual([ADDRESS, ADDRESS, ADDRESS, "http://a.co/b"]);
  expect(rest).toEqual([report, notLink]);
});
