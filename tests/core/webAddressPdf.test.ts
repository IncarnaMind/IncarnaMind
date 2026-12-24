/** A PDF at an address the User adds is kept as the file it is (#5152). */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import { waitForProcessing } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const REPORT = buildPdf([{ lines: ["The annual report counts 48 trained volunteers."] }]);

async function setUp() {
  const heard: { path: string; cookie: string | undefined }[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    heard.push({ path, cookie: request.headers.cookie });
    const file = (type: string, body: Uint8Array | string) => {
      response.writeHead(200, { "Content-Type": type, "Set-Cookie": "seen=1" });
      response.end(body);
    };
    if (path === "/reports/annual%20report.pdf") return file("application/pdf", REPORT);
    if (path === "/files/7.pdf") return file("application/octet-stream", REPORT);
    if (path === "/files/7") return file("application/octet-stream", REPORT);
    if (path === "/paywall.pdf") return file("application/pdf", "<html>Sign in</html>");
    if (path === "/moved.pdf") {
      response.writeHead(302, { Location: "/files/7.pdf" });
      return response.end();
    }
    return file("image/png", "png");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dataDir = await createTempDataFolder();
  // The page's limit is smaller than the PDF, whose own limit it has.
  const core = startCore(dataDir, {
    webPages: { fetch, limits: { timeoutMs: 1_000, maxBytes: 200 } },
  });
  return { core, site, heard, dataDir };
}

// protects=a PDF at an address becomes the PDF Document it is, in the Folder asked for, fetched once without cookies, with its address and day kept; fails_when=the User is told it is a file and has to download and add it by hand, or it is fetched again on a second add
test("a PDF at an address is added as that PDF, once", async () => {
  const { core, site, heard, dataDir } = await setUp();
  const folder = await core.createLibraryGroup({ name: "Briefing", description: "" });
  const address = `${site}/reports/annual%20report.pdf`;

  const saved = await core.saveWebPage({ address, folderId: folder.id });
  if (saved.outcome !== "saved") throw new Error(JSON.stringify(saved));
  expect(saved).toMatchObject({ existing: false });
  expect(saved).not.toHaveProperty("notFiled");
  const [document] = await waitForProcessing(core, [saved.document.id]);
  expect(document).toMatchObject({
    kind: "pdf",
    name: "annual report",
    status: "ready",
    found: { address, provider: { id: "web", name: new URL(site).host } },
  });
  expect(Date.parse(document?.found?.fetchedAt ?? "")).not.toBeNaN();
  const path = document?.path ?? "";
  expect([basename(dirname(path)), basename(path)]).toEqual(["Sources", "annual report.pdf"]);
  expect(path).toContain(basename(dataDir));
  expect((await core.getLibrary()).assignments).toContainEqual(
    expect.objectContaining({ documentId: saved.document.id, groupId: folder.id }),
  );

  expect(await core.saveWebPage({ address })).toMatchObject({
    outcome: "saved",
    existing: true,
    document: { id: saved.document.id },
  });
  expect(heard).toEqual([{ path: "/reports/annual%20report.pdf", cookie: undefined }]);
});

test("a PDF sent without its type is told by its address; anything that isn't a PDF is refused", async () => {
  const { core, site } = await setUp();
  const outcome = async (path: string) => {
    const result = await core.saveWebPage({ address: `${site}${path}` });
    return result.outcome === "failed" ? result.failure.reason : result.document.name;
  };
  expect(await outcome("/files/7.pdf")).toBe("7");
  expect(await outcome("/moved.pdf")).toBe("moved");
  expect(await outcome("/files/7")).toBe("not-a-page");
  expect(await outcome("/paywall.pdf")).toBe("not-a-page");
  expect(await outcome("/picture")).toBe("not-a-page");
});
