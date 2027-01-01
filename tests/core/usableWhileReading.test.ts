import { readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core, Document, RecognizedLine, TextRecognizer } from "../../src/core";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";
import { shortRests } from "../helpers/fullDisk";
import { buildPdf, type PdfPage } from "../helpers/pdf";

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

const textPage = (n: number): PdfPage => ({
  lines: [
    `Slide ${n}: the harbour plan names wombat${n} berths.`,
    `Cranes on slide ${n} are listed with their costs and their dates.`,
  ],
});

/** Two pages of text, then a scanned page, then one more page of text. */
const MIXED: PdfPage[] = [textPage(1), textPage(2), { scan: picture }, textPage(4)];
const script: FakeScanScript = {
  pages: Object.fromEntries(
    [3, 5, 6].map((page) => [page, { lines: [`The scanned page says quokka${page} lives here.`] }]),
  ),
};

/** A recognizer that holds every page from `from` on until `open` is called; `started` once it holds one. */
function heldRecognizer(from = 1, pages: FakeScanScript = script) {
  const fake = createFakeTextRecognizer({ script: pages });
  const read: number[] = [];
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let asked = () => {};
  const started = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: async (picture, page): Promise<RecognizedLine[]> => {
      read.push(page);
      if (page >= from) {
        asked();
        await opened;
      }
      return fake.read(picture, page);
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  return { recognizer, read, open, started };
}

const scanning = (recognizer: TextRecognizer) => ({
  textRecognizer: recognizer,
  textRecognitionModelSource: NO_MODEL_FILES,
});

function waitForState(core: Core, check: (documents: Document[]) => void): Promise<Document[]> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const stop = core.on("document.status", attempt);
    function attempt() {
      if (settled) return;
      void core.listDocuments().then(
        (documents) => {
          if (settled) return;
          try {
            check(documents);
          } catch {
            return;
          }
          settled = true;
          stop();
          resolve(documents);
        },
        (error: unknown) => {
          settled = true;
          stop();
          reject(error);
        },
      );
    }
    attempt();
  });
}

const one = (documents: Document[], id: string) => documents.find((each) => each.id === id);

const usable = (core: Core, id: string) =>
  waitForState(core, (documents) => {
    expect(one(documents, id)?.status).toBe("ready");
    expect(one(documents, id)?.stillReading?.pages).toEqual([3]);
  }).then((documents) => one(documents, id) as Document);

const read = (core: Core, id: string) =>
  waitForState(core, (documents) => {
    expect(one(documents, id)?.status).toBe("ready");
    expect(one(documents, id)?.stillReading).toBeUndefined();
  }).then((documents) => one(documents, id) as Document);

const found = async (core: Core, words: string) =>
  (await core.searchPassages(words, { mode: "keyword" })).map((each) => each.documentId);

const rows = (dataDir: string, id: string) => ({
  pages: queryDatabase<{ id: string; page: number; text: string }>(
    dataDir,
    "SELECT id, page, text FROM document_pages WHERE document_id = ? AND deleted_at IS NULL ORDER BY page",
    [id],
  ),
  passages: queryDatabase<{ id: string; text: string; position: number }>(
    dataDir,
    "SELECT id, text, position FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
    [id],
  ),
});

async function addMixed(core: Core, pages: PdfPage[] = MIXED, name = "Harbour plan.pdf") {
  const sources = await createSourceFolder();
  const file = await writeSourceFile(sources, name, buildPdf(pages));
  const {
    documents: [document],
  } = await core.addDocuments([file]);
  if (!document) throw new Error("The PDF wasn't added.");
  return { document, file, sources };
}

describe("a PDF with a text layer is usable while its scanned pages are read (#3289)", () => {
  // protects=a mixed PDF can be searched by its text pages while its picture is read, its row says so, and the rest lands without storing the text pages again; fails_when=the Document waits for its pictures, or the last store rewrites its text pages' rows or Passages; no_claim=the embedding of Passages, with no model here.
  test("its text pages are searchable at once, and kept as they were when the rest lands", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);

    const early = await usable(core, document.id);
    expect(early.stillReading).toEqual({ pages: [3], waiting: false });
    expect(await found(core, "wombat1")).toEqual([document.id]);
    expect(await found(core, "wombat4")).toEqual([document.id]);
    expect(await found(core, "quokka3")).toEqual([]);
    const before = rows(dataDir, document.id);
    expect(before.pages.map((each) => each.page)).toEqual([1, 2, 3, 4]);
    expect(before.pages[2]?.text).toBe("");

    held.open();
    const done = await read(core, document.id);
    expect(done.contentHash).toBe(early.contentHash);
    const after = rows(dataDir, document.id);
    expect(await found(core, "quokka3")).toEqual([document.id]);
    const textRows = (all: typeof before) => all.pages.filter((each) => each.page !== 3);
    expect(textRows(after)).toEqual(textRows(before));
    const textPassages = (all: typeof before) =>
      all.passages.filter((each) => !each.text.includes("quokka3") && each.text !== "");
    expect(textPassages(after).map((each) => each.id)).toEqual(
      textPassages(before).map((each) => each.id),
    );
    expect(held.read).toEqual([3]);
  });

  // protects=a PDF of pictures only still waits to be read, as it always has; fails_when=it is called ready with no text; no_claim=none beyond protects.
  test("a scan with no text of its own isn't ready before its pictures are read", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core, [{ scan: picture }, { scan: picture }]);
    await held.started;
    const now = one(await core.listDocuments(), document.id);
    expect(now?.status).toBe("extracting");
    expect(now?.stillReading).toBeUndefined();
  });

  // protects=a file Check made while the picture is read holds every page, its picture's text too, as one made once the file is read does; fails_when=it is made from the text pages alone and never checks what the picture says; no_claim=the run that checks its claims, with no model here.
  test("a check of the file itself waits for its pictures", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);
    await usable(core, document.id);

    const started = core.checkItem({ item: { kind: "file", documentId: document.id } });
    held.open();
    await started;
    const check = await core.readCheckDoc({ kind: "file", documentId: document.id });
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    Y.applyUpdate(doc, check?.state ?? new Uint8Array());
    const text = doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
    expect(text).toContain("wombat1");
    expect(text).toContain("quokka3");
  });

  // protects=a Citation of a text page is found while the picture is read and still after; fails_when=the last store moves the text it cites; no_claim=none beyond protects.
  test("a Citation of a text page stays found when the rest lands", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);
    await usable(core, document.id);
    const cited = {
      mindId: null,
      documentId: document.id,
      pageFrom: 4,
      pageTo: 4,
      quote: "the harbour plan names wombat4 berths",
    };
    const first = await core.recheckCitation(cited);
    expect(first).toMatchObject({ check: "found" });

    held.open();
    await read(core, document.id);
    const second = await core.recheckCitation(cited);
    expect(second).toMatchObject({ check: "found" });
    expect(second).toEqual(first);
  });

  // protects=a Citation of a text page's heading stays found once the scanned pages, headed the same, are read; fails_when=the heading then counts as a running header and is cut from the text page; no_claim=none beyond protects.
  test("a heading the scanned pages repeat stays on the text page it was cited from", async () => {
    const dataDir = await createTempDataFolder();
    const heading = "Harbour Allocation Register";
    const held = heldRecognizer(1, {
      pages: Object.fromEntries(
        [2, 3].map((page) => [
          page,
          { lines: [heading, `The scanned page says quokka${page} lives here.`] },
        ]),
      ),
    });
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core, [
      { lines: [heading, "The berths are listed by number in this register."] },
      { scan: picture },
      { scan: picture },
    ]);
    await waitForState(core, (documents) =>
      expect(one(documents, document.id)?.stillReading?.pages).toEqual([2, 3]),
    );
    const cited = {
      mindId: null,
      documentId: document.id,
      pageFrom: 1,
      pageTo: 1,
      quote: heading,
    };
    expect(await core.recheckCitation(cited)).toMatchObject({ check: "found" });

    held.open();
    await read(core, document.id);
    expect(await found(core, "quokka3")).toEqual([document.id]);
    expect(await core.recheckCitation(cited)).toMatchObject({ check: "found" });
  });

  // protects=quit while the picture is read, the next start shows the text usable, reads only the picture, and stores no text page again; fails_when=it is shown blocked, reads its text again, or stores the text pages anew; no_claim=none beyond protects.
  test("after a quit, it is usable at once and reads only its picture", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    const { document } = await addMixed(core);
    await usable(core, document.id);
    const before = rows(dataDir, document.id);
    core.close();

    const second = heldRecognizer();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    const shown = one(await again.listDocuments(), document.id);
    expect(shown?.status).toBe("ready");
    expect(shown?.stillReading?.pages).toEqual([3]);
    expect(await found(again, "wombat2")).toEqual([document.id]);
    second.open();
    await read(again, document.id);
    expect(second.read).toEqual([3]);
    const after = rows(dataDir, document.id);
    expect(after.pages.filter((each) => each.page !== 3)).toEqual(
      before.pages.filter((each) => each.page !== 3),
    );
    expect(await found(again, "quokka3")).toEqual([document.id]);
  });

  // protects=quit after some of its pictures are read, the next start reads only those it hadn't, and stores no page twice; fails_when=it reads a picture again; no_claim=the picture under way at the quit, read again.
  test("after a quit midway through its pictures, it reads on from the first unread one", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer(5);
    const core = startCore(dataDir, scanning(held.recognizer));
    const { document } = await addMixed(core, [...MIXED, { scan: picture }, { scan: picture }]);
    await held.started;
    expect(held.read).toEqual([3, 5]);
    core.close();

    const second = heldRecognizer();
    second.open();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    await read(again, document.id);
    expect(second.read).toEqual([5, 6]);
    for (const page of [3, 5, 6])
      expect(await found(again, `quokka${page}`)).toEqual([document.id]);
    expect(await found(again, "wombat4")).toEqual([document.id]);
  });

  // protects=a half-read PDF another program holds as the app starts has its pictures read on in the same start, once it can be opened; fails_when=it says it is still being read until the next start
  test("its file refused at the next start, its picture is read on after a rest (#5195)", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    const { document } = await addMixed(core);
    await usable(core, document.id);
    core.close();

    shortRests();
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { postMessage } = Worker.prototype;
    let refusals = 0;
    vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, ...given) {
      const { id, job } = given[0] as { id: number; job?: { task: string } };
      if (job?.task !== "process" || refusals === 2) return postMessage.apply(this, given);
      refusals++;
      const result = { outcome: "file-unreadable", gone: false, message: "It is in use." };
      setImmediate(() => this.emit("message", { id, result }));
    });
    const second = heldRecognizer();
    second.open();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    await read(again, document.id);
    expect(refusals).toBe(2);
    expect(second.read).toEqual([3]);
    expect(await found(again, "quokka3")).toEqual([document.id]);
  });

  // protects=after a crash mid-read, the text stays usable and the picture is read on; fails_when=the Document is shown failed or its text is gone; no_claim=none beyond protects.
  test("after a crash, its text stays usable and its picture is read on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    const { document } = await addMixed(core);
    await usable(core, document.id);
    core.close();
    // A crash leaves the row as it was while the picture was read: nothing more to write.
    expect(
      queryDatabase(dataDir, "SELECT status FROM documents WHERE id = ?", [document.id]),
    ).toEqual([{ status: "ready" }]);

    const second = heldRecognizer();
    second.open();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    await read(again, document.id);
    expect(second.read).toEqual([3]);
    expect(await found(again, "quokka3")).toEqual([document.id]);
  });

  // protects=quit while the picture of a PDF whose form couldn't be read is read, the next start reads the picture on; fails_when=the note that its form wasn't read keeps the picture pending for good; no_claim=reading the form itself.
  test("after a quit, a PDF whose form wasn't read still reads its picture on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    const sources = await createSourceFolder();
    const file = await writeSourceFile(
      sources,
      "Harbour form.pdf",
      buildPdf(MIXED, {
        xfa: '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread</record></xfa:data></xfa:datasets></xdp:xdp>',
      }),
    );
    const {
      documents: [document],
    } = await core.addDocuments([file]);
    if (!document) throw new Error("The PDF wasn't added.");
    const early = await waitForState(core, (documents) =>
      expect(one(documents, document.id)?.stillReading?.pages).toEqual([3]),
    );
    expect(one(early, document.id)?.failure?.reason).toBe("forms-unread");
    expect(await found(core, "wombat1")).toEqual([document.id]);
    core.close();

    const second = heldRecognizer();
    second.open();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    await waitForState(again, (documents) =>
      expect(one(documents, document.id)?.stillReading).toBeUndefined(),
    );
    expect(second.read).toEqual([3]);
    expect(await found(again, "quokka3")).toEqual([document.id]);
  });

  // protects=deleted while its picture is read, the last store doesn't bring its text back; fails_when=the Document or its Passages come back; no_claim=none beyond protects.
  test("deleted between the two stores, it stays deleted", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);
    await usable(core, document.id);
    await core.deleteDocument(document.id);
    held.open();
    // A second file read to its end: the first one's last store, had it run, is before it.
    const { document: other } = await addMixed(
      core,
      [textPage(7), { scan: picture }],
      "Other plan.pdf",
    );
    await waitForState(core, (documents) => {
      expect(one(documents, other.id)?.stillReading).toBeUndefined();
      expect(one(documents, other.id)?.status).toBe("ready");
    });
    expect(one(await core.listDocuments(), document.id)).toBeUndefined();
    expect(await found(core, "wombat1")).toEqual([]);
    expect(await found(core, "quokka3")).toEqual([]);
    expect(rows(dataDir, document.id).passages).toEqual([]);
  });

  // protects=deleted while its picture is read and brought back at once (Undo), it reads the picture and keeps its text as it was; fails_when=it stays "waiting until the next start" and its scanned page is never read; no_claim=none beyond protects.
  test("deleted between the two stores and restored at once, it reads its picture on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);
    await usable(core, document.id);
    const before = rows(dataDir, document.id);
    await core.deleteDocument(document.id);
    await core.restore([{ kind: "document", id: document.id }]);
    expect(one(await core.listDocuments(), document.id)?.stillReading?.pages).toEqual([3]);
    expect(await found(core, "wombat2")).toEqual([document.id]);

    held.open();
    await read(core, document.id);
    expect(await found(core, "quokka3")).toEqual([document.id]);
    expect(rows(dataDir, document.id).pages.filter((each) => each.page !== 3)).toEqual(
      before.pages.filter((each) => each.page !== 3),
    );
  });

  // protects=deleted while its picture is read, the app restarted, then restored from Recently deleted, it reads the picture on; fails_when=the start that didn't see it deleted never learns its pages are pending; no_claim=none beyond protects.
  test("deleted between the two stores, restored after a restart, it reads its picture on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    const { document } = await addMixed(core);
    await usable(core, document.id);
    await core.deleteDocument(document.id);
    core.close();

    const second = heldRecognizer();
    const again = startCore(dataDir, scanning(second.recognizer));
    onTestFinished(() => again.close());
    await again.restore([{ kind: "document", id: document.id }]);
    expect(one(await again.listDocuments(), document.id)?.stillReading?.pages).toEqual([3]);
    second.open();
    await read(again, document.id);
    expect(second.read).toEqual([3]);
    expect(await found(again, "quokka3")).toEqual([document.id]);
    expect(await found(again, "wombat2")).toEqual([document.id]);
  });

  // protects=its Linked folder unlinked while its picture is read and linked again, the Document comes back and reads its picture on; fails_when=it comes back with its page pending for good; no_claim=none beyond protects.
  test("its Linked folder unlinked between the two stores and linked again, it reads its picture on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    await writeSourceFile(sources, "Harbour plan.pdf", buildPdf(MIXED));
    const linked = await core.addLinkedFolder(sources);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);

    await core.removeLinkedFolder(linked.id);
    await core.addLinkedFolder(sources);
    await core.reconcileDocuments();
    held.open();
    const back = await waitForState(core, (documents) => {
      const again = documents.find((each) => each.name === "Harbour plan");
      expect(again?.status).toBe("ready");
      expect(again?.stillReading).toBeUndefined();
    });
    const again = back.find((each) => each.name === "Harbour plan");
    expect(await found(core, "quokka3")).toEqual([again?.id]);
    expect(await found(core, "wombat2")).toEqual([again?.id]);
  });

  // protects=its file moved out of its Linked folder while its picture is read and back again, it reads its picture on; fails_when=it is back with its page pending for good; no_claim=none beyond protects.
  test("its file moved away between the two stores and back, it reads its picture on", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    const files = join(sources, "linked");
    await mkdir(files);
    const elsewhere = join(sources, "elsewhere");
    await mkdir(elsewhere);
    const file = await writeSourceFile(files, "Harbour plan.pdf", buildPdf(MIXED));
    await core.addLinkedFolder(files);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);

    await rename(file, join(elsewhere, "Harbour plan.pdf"));
    await core.reconcileDocuments();
    expect(one(await core.listDocuments(), document.id)?.fileStatus).toBe("missing");
    await rename(join(elsewhere, "Harbour plan.pdf"), file);
    await core.reconcileDocuments();
    held.open();
    await read(core, document.id);
    expect(await found(core, "quokka3")).toEqual([document.id]);
  });

  // protects=its file replaced by a new version while its picture is read, the new version is read from its first page and the old pending page is dropped; fails_when=the new version waits on the old one's pages, or keeps its text; no_claim=none beyond protects.
  test("its file replaced between the two stores, the new version is read whole", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    await writeSourceFile(sources, "Harbour plan.pdf", buildPdf(MIXED));
    await core.addLinkedFolder(sources);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);

    await writeSourceFile(sources, "Harbour plan.pdf", buildPdf([textPage(8), { scan: picture }]));
    await core.reconcileDocuments();
    held.open();
    await waitForState(core, (documents) => {
      expect(one(documents, document.id)?.stillReading).toBeUndefined();
      expect(one(documents, document.id)?.status).toBe("ready");
    });
    await expect.poll(() => found(core, "wombat8")).toEqual([document.id]);
    expect(await found(core, "wombat1")).toEqual([]);
  });

  // protects=moved out of its Linked folder while its picture is read, the last store doesn't bring it back within reach; fails_when=it is searchable again, or its row still says it reads; no_claim=the text kept for a missing file, as for any file read when it went.
  test("moved out of its Linked folder between the two stores, it stays out of reach", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    const files = join(sources, "linked");
    await mkdir(files);
    const elsewhere = join(sources, "elsewhere");
    await mkdir(elsewhere);
    const file = await writeSourceFile(files, "Harbour plan.pdf", buildPdf(MIXED));
    await core.addLinkedFolder(files);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);

    await rename(file, join(elsewhere, "Harbour plan.pdf"));
    await core.reconcileDocuments();
    const moved = one(await core.listDocuments(), document.id);
    expect(moved?.fileStatus).toBe("missing");
    expect(moved?.stillReading).toBeUndefined();
    held.open();
    await writeSourceFile(files, "Other plan.pdf", buildPdf([textPage(7), { scan: picture }]));
    await core.reconcileDocuments();
    await waitForState(core, (documents) => {
      const other = documents.find((each) => each.name === "Other plan");
      expect(other?.status).toBe("ready");
      expect(other?.stillReading).toBeUndefined();
    });
    // Kept as any file gone from its folder is.
    const gone = one(await core.listDocuments(), document.id);
    expect(gone?.fileStatus).toBe("missing");
    expect(gone?.stillReading).toBeUndefined();
    expect(await found(core, "wombat1")).toEqual([]);
    expect(await found(core, "quokka3")).toEqual([]);
    await rm(elsewhere, { recursive: true });
  });

  // protects=twenty files of text and pictures read through one scan at a time are each usable before the first picture is read; fails_when=a file waits behind another's pictures; no_claim=the order their pictures are read in.
  test("twenty files are each usable before the first picture is read", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, { ...scanning(held.recognizer), scansAtOnce: 1 });
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    const paths = [];
    for (let n = 1; n <= 20; n++) {
      paths.push(
        await writeSourceFile(
          sources,
          `Plan ${n}.pdf`,
          buildPdf([textPage(100 + n), { scan: picture }]),
        ),
      );
    }
    const { documents } = await core.addDocuments(paths);
    const ids = documents.map((each) => each.id);
    await waitForState(core, (all) => {
      for (const id of ids) {
        expect(one(all, id)?.status).toBe("ready");
        expect(one(all, id)?.stillReading?.pages).toEqual([2]);
      }
    });
    expect(await found(core, "wombat120")).toHaveLength(1);
    held.open();
  });

  // protects=a Linked folder paused while its picture is read shows that it waits, not that it reads; fails_when=the row says it reads while nothing is read; no_claim=none beyond protects.
  test("paused, the row says the picture waits", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    await writeSourceFile(sources, "Harbour plan.pdf", buildPdf(MIXED));
    const linked = await core.addLinkedFolder(sources);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);

    await core.setLinkedFolderPaused(linked.id, true);
    await waitForState(core, (documents) => {
      expect(one(documents, document.id)?.stillReading).toEqual({ pages: [3], waiting: true });
      expect(one(documents, document.id)?.status).toBe("ready");
    });
    expect(await found(core, "wombat1")).toEqual([document.id]);

    held.open();
    await core.setLinkedFolderPaused(linked.id, false);
    await read(core, document.id);
    expect(await found(core, "quokka3")).toEqual([document.id]);
  });

  // protects=a check of the file while its pictures wait (paused, or no reader) goes ahead with what is read, as for a page that couldn't be read; fails_when=it waits for pages nothing is reading, and never ends; no_claim=the run that checks its claims, with no model here.
  test("a check of the file itself, while its pictures wait, goes ahead with its text", async () => {
    const dataDir = await createTempDataFolder();
    const held = heldRecognizer();
    const core = startCore(dataDir, scanning(held.recognizer));
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    await writeSourceFile(sources, "Harbour plan.pdf", buildPdf(MIXED));
    const linked = await core.addLinkedFolder(sources);
    await core.reconcileDocuments();
    const document = (await core.listDocuments()).find((each) => each.name === "Harbour plan");
    if (!document) throw new Error("The linked PDF wasn't added.");
    await usable(core, document.id);
    await core.setLinkedFolderPaused(linked.id, true);
    await waitForState(core, (documents) =>
      expect(one(documents, document.id)?.stillReading?.waiting).toBe(true),
    );

    await core.checkItem({ item: { kind: "file", documentId: document.id } });
    const check = await core.readCheckDoc({ kind: "file", documentId: document.id });
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    Y.applyUpdate(doc, check?.state ?? new Uint8Array());
    expect(doc.getXmlFragment(MIND_CONTENT_FIELD).toString()).toContain("wombat1");
  }, 15_000);

  // protects=a picture that can't be read leaves the text usable and says which page wasn't read; fails_when=the Document stays reading for ever, or loses its text; no_claim=none beyond protects.
  test("a picture that fails leaves its text usable and its page named unread", async () => {
    const dataDir = await createTempDataFolder();
    const fake = createFakeTextRecognizer({ script });
    const recognizer: TextRecognizer = {
      load: (files) => fake.load(files),
      read: async () => {
        throw new Error("The model failed on this page.");
      },
      readFile: (file, page) => fake.readFile(file, page),
      close: () => fake.close(),
    };
    const core = startCore(dataDir, scanning(recognizer));
    onTestFinished(() => core.close());
    const { document } = await addMixed(core);
    const done = await waitForState(core, (documents) => {
      expect(one(documents, document.id)?.stillReading).toBeUndefined();
      expect(one(documents, document.id)?.failure?.reason).toBe("pages-unread");
    });
    expect(one(done, document.id)?.failure).toMatchObject({ pages: [3] });
    expect(await found(core, "wombat1")).toEqual([document.id]);
  });
});
