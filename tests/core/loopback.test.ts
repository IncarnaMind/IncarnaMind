import { describe, expect, test } from "vitest";
import { serviceAt } from "../../src/core/providers/service";
import { isLoopbackHost } from "../../src/shared/loopback";

describe("addresses on this computer", () => {
  test.each([
    ["127.0.0.1", true],
    ["127.0.0.2", true],
    ["[::1]", true],
    ["localhost", true],
    ["LOCALHOST", true],
    ["work.localhost", true],
    ["localhost.", false],
    ["localhost.example", false],
    ["localhost-other", false],
    ["0.0.0.0", true],
    ["example.test", false],
  ])("%s is local: %s", (host, local) => {
    expect(isLoopbackHost(host)).toBe(local);
    expect(serviceAt(`http://${host}:1234`, "Server") === null).toBe(local);
  });
  test("an unbracketed IPv6 loopback is local too", () => {
    expect(isLoopbackHost("::1")).toBe(true);
  });
});
