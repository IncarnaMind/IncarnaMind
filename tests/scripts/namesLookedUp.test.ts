import { describe, expect, test } from "vitest";
import { namesNotTold, toldPage } from "../../scripts/namesLookedUp";

const PAGE = "Update checks go to `api.github.com` and release-assets.githubusercontent.com.";
const asked = (...names: string[]) =>
  names
    .flatMap((name) => [
      `1798124945.944523 lo    In  IP 127.0.0.1.46370 > 127.0.0.53.53: 28877+ [1au] A? ${name}. (89)`,
      `1798124945.944525 eth0  Out IP 10.1.1.110.58032 > 168.63.129.16.53: 24699+ HTTPS? ${name}. (69)`,
      `1798124945.944927 lo    In  IP 127.0.0.53.53 > 127.0.0.1.46370: 28877 1/0/1 A 10.0.0.1 (96)`,
    ])
    .join("\n");

describe("the names looked up while the smoke specs run", () => {
  test("one the Privacy page doesn't name is told, once", () => {
    expect(
      namesNotTold(asked("Redirector.gvt1.com", "redirector.gvt1.com", "api.github.com"), PAGE),
    ).toEqual(["redirector.gvt1.com"]);
  });

  test("the runner's own names and the names no server can have are left out", () => {
    const names = [
      "results-receiver.actions.githubusercontent.com",
      "tides.example.us-west-2.compute.internal",
      "listener-hears.invalid.ec2.internal",
      "api.snapcraft.io",
      "tides.example",
      "localhost",
    ];
    expect(namesNotTold(asked(...names), PAGE)).toEqual([]);
  });

  test("a provider the User can choose is told, whichever file of the catalog holds its address", () => {
    const names = ["api.openai.com", "api.groq.com", "api.cohere.ai"];
    expect(namesNotTold(asked(...names, "api.openai.com.evil.net"), toldPage())).toEqual([
      "api.openai.com.evil.net",
    ]);
  });

  test("a name that only holds a named one isn't told by it", () => {
    expect(namesNotTold(asked("api.github.com.evil.net"), PAGE)).toEqual([
      "api.github.com.evil.net",
    ]);
  });
});
