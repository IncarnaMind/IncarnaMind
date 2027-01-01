import { expect, test } from "vitest";
import { addressesIn, linkedPage, pageKey, shownPage } from "../../src/shared/linkedPages";

// protects=a file from someone else can't make the app offer an address on this computer or its network; fails_when=one of these is counted or filled in
test.each([
  "http://localhost/admin",
  "http://localhost:8080/",
  "http://127.0.0.1/",
  "http://2130706433/",
  "http://0x7f.1/",
  "http://[::1]/",
  "http://192.168.1.1/router",
  "http://10.0.0.5:9200/_all",
  "http://169.254.169.254/latest/meta-data",
  "http://nas/files",
  "http://printer.local/",
  "http://wiki.internal/",
  "https://router.home.arpa/",
  "file:///etc/passwd",
  "ftp://files.example/a",
  "mailto:ann@kestrelbay.example",
  "javascript:alert(1)",
  "data:text/html,hi",
  "#section",
  "",
])("%s isn't a page to add", (href) => {
  expect(linkedPage(href)).toBeNull();
});

test("a paper's own address is the reference check's work, not a page", () => {
  expect(linkedPage("https://doi.org/10.1000/xyz123")).toBeNull();
  expect(linkedPage("https://arxiv.org/abs/2401.01234")).toBeNull();
  expect(linkedPage("https://www.kestrelbay.example/doi")).toBe(
    "https://www.kestrelbay.example/doi",
  );
});

test("the same page is one, however its address is written", () => {
  const key = pageKey("https://www.kestrelbay.example/fares");
  for (const each of [
    "http://kestrelbay.example/fares",
    "https://kestrelbay.example/fares/",
    "https://www.kestrelbay.example/fares#from-april",
  ])
    expect(pageKey(linkedPage(each) ?? "")).toBe(key);
  expect(pageKey("https://kestrelbay.example/fares?year=2025")).not.toBe(key);
});

test("addresses written out are read without the sentence's punctuation", () => {
  expect(
    addressesIn(
      "See https://a.example/one, (www.b.example/two) and https://c.example/x_(y). 见https://d.example/三月，以及 http://e.example/五。",
    ),
  ).toEqual([
    "https://a.example/one",
    "www.b.example/two",
    "https://c.example/x_(y)",
    "https://d.example/三月",
    "http://e.example/五",
  ]);
  expect(addressesIn("Write to ann@www.example or 3.www")).toEqual([]);
});

test("an address is shown by its site and path, never its query", () => {
  expect(shownPage("https://www.kestrelbay.example/members?token=abc")).toBe(
    "kestrelbay.example/members",
  );
  expect(shownPage("https://kestrelbay.example/")).toBe("kestrelbay.example");
});
