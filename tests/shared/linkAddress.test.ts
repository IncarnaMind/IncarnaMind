import { expect, test } from "vitest";
import { mailAddressOf, shownAddress } from "../../src/shared/linkAddress";

test.each([
  ["mailto:ada@example.com", "ada@example.com"],
  ["mailto:ada@example.com?subject=Hi&body=text&attach=/etc/hosts", "ada@example.com"],
  ["mailto:ada@example.com,%20bob@example.com", "ada@example.com,bob@example.com"],
  ["mailto:ada%2Bnotes@example.com", "ada+notes@example.com"],
  ["mailto:李@例子.com", "李@例子.com"],
])("%s names the address only", (url, address) => {
  expect(mailAddressOf(url)).toBe(address);
});

test.each([
  "mailto:",
  "mailto:?to=ada@example.com",
  "mailto:ada@example.com%3Fattach=%2Fetc%2Fhosts",
  "mailto:ada@example.com%0ABcc:bob@example.com",
  "mailto:%E0%A4%A",
  "https://ada@example.com",
])("%s names no address", (url) => {
  expect(mailAddressOf(url)).toBeNull();
});

test("the address shown is the website a link opens, not the name in front of an @", () => {
  expect(shownAddress("https://bank.example@other.example/pay?id=1")).toBe(
    "https://other.example/pay?id=1",
  );
  expect(shownAddress("https://раураl.example/")).toBe("https://xn--l-7sba6dbr.example/");
  expect(shownAddress("mailto:ada@example.com?subject=Hi")).toBe("ada@example.com");
});

test.each(["file:///etc/hosts", "javascript:alert(1)", "incarnamind-doc://x", "#part", ""])(
  "%s has no address to show",
  (url) => {
    expect(shownAddress(url)).toBeNull();
  },
);
