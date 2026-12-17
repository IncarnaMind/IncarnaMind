import { mkdir, truncate, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSettler, GIVE_UP_MS, type Look, lookAt } from "../../src/core/documents/settle";
import { fsWatchFolder } from "../../src/core/documents/watcher";
import { createSourceFolder } from "../helpers/documents";

/*
 * A copy into a Linked folder that stalls is read once it has finished, not partway (#4407): a
 * normal save still shows after two looks 0.3 s apart, and a file that keeps being written isn't
 * read over and over.
 */

const SETTLE_MS = 300;

/** Files as the settler looks at them: a size that grows, and whether the system calls it done. */
function disk() {
  const files = new Map<
    string,
    { size: number; mtime: number; finished: boolean; ends: boolean }
  >();
  const reports: { path: string; signature: string; at: number }[] = [];
  const settler = createSettler(
    SETTLE_MS,
    (path, signature) => reports.push({ path, signature, at: Date.now() }),
    async (path): Promise<Look> => {
      const file = files.get(path);
      return file
        ? { signature: `f:${file.size}:${file.mtime}`, finished: file.finished, ends: file.ends }
        : { signature: "gone", finished: true };
    },
  );
  const write = (path: string, size: number, finished = true, ends = false) => {
    files.set(path, { size, mtime: Date.now(), finished, ends });
    settler.touched(path);
  };
  const remove = (path: string) => {
    files.delete(path);
    settler.touched(path);
  };
  const reportsOf = (path: string) => reports.filter((each) => each.path === path);
  return { settler, write, remove, reportsOf, files };
}

/** A copy that writes `parts` pieces 0.1 s apart, a PDF unfinished until its last. */
async function copyPart(
  write: (size: number, finished: boolean) => void,
  from: number,
  to: number,
) {
  for (let part = from; part <= to; part += 1) {
    write(part * 100_000, false);
    await vi.advanceTimersByTimeAsync(100);
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("when a changed file is read (#4407)", () => {
  test("a normal save shows after two looks 0.3 s apart, as before", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const started = Date.now();
    write("/folder/Notes.docx", 20_000);
    await vi.advanceTimersByTimeAsync(600);
    expect(reportsOf("/folder/Notes.docx").map((each) => each.at - started)).toEqual([600]);
  });

  test("eight saves in a row, each as soon as the last showed, each show after 0.6 s, as before", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const saved: number[] = [];
    for (let save = 1; save <= 8; save += 1) {
      saved.push(Date.now());
      write("/folder/Notes.md", 20_000 + save);
      await vi.advanceTimersByTimeAsync(600);
    }
    expect(reportsOf("/folder/Notes.md").map((each, at) => each.at - (saved[at] ?? 0))).toEqual(
      Array(8).fill(600),
    );
  });

  test("saving every ten seconds for ten minutes shows every save after 0.6 s", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const saved: number[] = [];
    for (let save = 1; save <= 60; save += 1) {
      saved.push(Date.now());
      write("/folder/Notes.docx", 20_000 + save);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    const waits = reportsOf("/folder/Notes.docx").map((each, at) => each.at - (saved[at] ?? 0));
    expect(waits).toEqual(Array(60).fill(600));
  });

  for (const stallMs of [5_000, 60_000]) {
    test(`a copy stalled for ${stallMs / 1000} s is read once, when it has finished`, async () => {
      vi.useFakeTimers();
      const { write, reportsOf } = disk();
      const path = "/folder/Report.pdf";
      await copyPart((size, finished) => write(path, size, finished), 1, 10);
      await vi.advanceTimersByTimeAsync(stallMs);
      expect(reportsOf(path)).toEqual([]);
      await copyPart((size, finished) => write(path, size, finished), 11, 19);
      write(path, 2_000_000, true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reportsOf(path).map((each) => each.signature)).toEqual([
        expect.stringMatching(/^f:2000000:/),
      ]);
    });
  }

  test("a long copy is read 0.6 s after it ends when it ends as a PDF does; plain text stands still half as long as it was written", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const started = Date.now();
    for (let part = 1; part <= 200; part += 1) {
      write("/folder/Long.pdf", part * 10_000, false);
      write("/folder/long.txt", part * 10_000);
      await vi.advanceTimersByTimeAsync(100);
    }
    write("/folder/Long.pdf", 2_010_000, true, true);
    const ended = Date.now();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reportsOf("/folder/Long.pdf").map((each) => each.at - ended)).toEqual([600]);
    const [text] = reportsOf("/folder/long.txt").map((each) => each.at - started);
    expect(text).toBeGreaterThan(29_000);
    expect(reportsOf("/folder/long.txt")).toHaveLength(1);
  });

  test("a copy that ends early, as when the drive is pulled, is read once after the give-up time", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const path = "/folder/Slides.pptx";
    await copyPart((size, finished) => write(path, size, finished), 1, 5);
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS - 10_000);
    expect(reportsOf(path)).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reportsOf(path).map((each) => each.signature)).toEqual([
      expect.stringMatching(/^f:500000:/),
    ]);
  });

  test("a save that replaces the file is read once, as the new file, never as gone", async () => {
    vi.useFakeTimers();
    const { write, remove, reportsOf } = disk();
    const path = "/folder/Plan.docx";
    write(path, 10_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reportsOf(path)).toHaveLength(1);
    write("/folder/~$Plan.tmp", 12_000);
    remove(path);
    await vi.advanceTimersByTimeAsync(20);
    write(path, 12_000);
    remove("/folder/~$Plan.tmp");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reportsOf(path).map((each) => each.signature)).toEqual([
      expect.stringMatching(/^f:10000:/),
      expect.stringMatching(/^f:12000:/),
    ]);
  });

  test("a download under a temporary name is read once under its own name, complete", async () => {
    vi.useFakeTimers();
    const { write, remove, reportsOf } = disk();
    const temporary = "/folder/Paper.pdf.crdownload";
    for (let part = 1; part <= 30; part += 1) {
      write(temporary, part * 50_000);
      await vi.advanceTimersByTimeAsync(100);
    }
    remove(temporary);
    write("/folder/Paper.pdf", 1_500_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reportsOf("/folder/Paper.pdf").map((each) => each.signature)).toEqual([
      expect.stringMatching(/^f:1500000:/),
    ]);
    expect(reportsOf(temporary).map((each) => each.signature)).toEqual(["gone"]);
  });

  test("two copies at once, stalled at different times, are each read once when finished", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const first = "/folder/A.pdf";
    const second = "/folder/B.xlsx";
    for (let part = 1; part <= 10; part += 1) {
      write(first, part * 100_000, false);
      write(second, part * 80_000, false);
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(8_000);
    write(first, 1_100_000, true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reportsOf(first)).toHaveLength(1);
    expect(reportsOf(second)).toEqual([]);
    write(second, 900_000, true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reportsOf(second).map((each) => each.signature)).toEqual([
      expect.stringMatching(/^f:900000:/),
    ]);
    expect(reportsOf(first)).toHaveLength(1);
  });

  test("a log written to every second for three minutes isn't read over and over", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const path = "/folder/server.log.txt";
    for (let second = 1; second <= 180; second += 1) {
      write(path, second * 1_000);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(reportsOf(path).length).toBeLessThanOrEqual(8);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reportsOf(path).at(-1)?.signature).toMatch(/^f:180000:/);
  });

  test("a file added to every two seconds is read a few times at first, then once it stops", async () => {
    vi.useFakeTimers();
    const { write, reportsOf } = disk();
    const path = "/folder/download.csv";
    for (let step = 1; step <= 90; step += 1) {
      write(path, step * 2_000);
      await vi.advanceTimersByTimeAsync(2_000);
    }
    const during = reportsOf(path).length;
    expect(during).toBeLessThanOrEqual(12);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reportsOf(path).length).toBe(during + 1);
    expect(reportsOf(path).at(-1)?.signature).toMatch(/^f:180000:/);
  });
});

describe("what the system says of a file being written (#4407)", () => {
  test("a PDF or an Office file without its end is unfinished; with it, or plain text, finished", async () => {
    const folder = await createSourceFolder();
    const pdf = join(folder, "Paper.pdf");
    await writeFile(pdf, "%PDF-1.7\n1 0 obj << >> endobj\n");
    expect((await lookAt(pdf)).finished).toBe(false);
    await writeFile(pdf, "%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\nstartxref\n9\n%%EOF\n");
    expect((await lookAt(pdf)).finished).toBe(true);

    const docx = join(folder, "Notes.docx");
    await writeFile(docx, Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(4_000)]));
    expect((await lookAt(docx)).finished).toBe(false);
    const end = Buffer.alloc(22 + 5);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(5, 20);
    const body = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(4_000)]);
    for (const cut of [4, 21, 22 + 4]) {
      await writeFile(docx, Buffer.concat([body, end.subarray(0, cut)]));
      expect((await lookAt(docx)).finished).toBe(false);
    }
    await writeFile(docx, Buffer.concat([body, end]));
    expect((await lookAt(docx)).finished).toBe(true);

    for (const cut of [
      "%PDF-1.7\nstartxref\n9\n%%EOF\n2 0 obj << >> endobj\n",
      "%PDF-1.7\n3 0 obj << /Length 60 >> stream\nBT (The report includes a literal %%EOF",
      "%PDF-1.7\n3 0 obj << /Length 60 >> stream\nBT (A line of its own:)\n%%EOF",
    ]) {
      await writeFile(pdf, cut);
      expect((await lookAt(pdf)).finished).toBe(false);
    }
    await writeFile(
      pdf,
      "%PDF-1.7\nstartxref\n9\n%%EOF\n2 0 obj << >> endobj\nstartxref 40\r%%EOF\r\n\0",
    );
    expect((await lookAt(pdf)).finished).toBe(true);

    const text = join(folder, "notes.md");
    await writeFile(text, "Half a sentence");
    expect(await lookAt(text)).toEqual({
      signature: expect.stringMatching(/^f:15:/),
      finished: true,
    });
    expect(await lookAt(join(folder, "missing.pdf"))).toEqual({
      signature: "gone",
      finished: true,
    });
    await mkdir(join(folder, "Sub"));
    expect((await lookAt(join(folder, "Sub"))).finished).toBe(true);
  });

  test.runIf(process.platform === "darwin")(
    "on macOS a file Finder is still copying, dated 24 January 1984, is unfinished",
    async () => {
      const folder = await createSourceFolder();
      const path = join(folder, "Copied.txt");
      await writeFile(path, "Copied text\n");
      const busy = new Date(Date.UTC(1984, 0, 24, 8));
      // Setting an earlier modified time moves an APFS file's creation date back with it.
      await utimes(path, busy, busy);
      expect((await lookAt(path)).finished).toBe(false);
      await utimes(path, new Date(), new Date());
      // Finder gives the copy its own creation date once done; a file made now has one already.
      const done = join(folder, "Done.txt");
      await writeFile(done, "Copied text\n");
      expect((await lookAt(done)).finished).toBe(true);
    },
  );

  test.runIf(process.platform === "darwin")(
    "on macOS a PDF with a size but nothing on disk, as a cloud placeholder, isn't read to look for its end",
    async () => {
      const folder = await createSourceFolder();
      const path = join(folder, "InTheCloud.pdf");
      await writeFile(path, "");
      await truncate(path, 200_000);
      expect((await lookAt(path)).finished).toBe(true);
    },
  );

  test("a stalled PDF copy into a watched folder is reported once, after it has finished", async () => {
    const folder = await createSourceFolder();
    const path = join(folder, "Stalled.pdf");
    const reports: string[][] = [];
    const watcher = fsWatchFolder(SETTLE_MS, 60_000)(folder, {
      onChange: (paths) => reports.push(paths),
      onError: () => undefined,
    });
    try {
      await new Promise((done) => setTimeout(done, 500));
      await writeFile(path, `%PDF-1.7\n${"1 0 obj << >> endobj\n".repeat(2_000)}`);
      await new Promise((done) => setTimeout(done, 3_000));
      expect(reports.flat().filter((each) => each === path)).toEqual([]);
      await writeFile(
        path,
        `%PDF-1.7\n${"1 0 obj << >> endobj\n".repeat(4_000)}trailer << >>\nstartxref\n9\n%%EOF\n`,
      );
      await vi.waitFor(() => expect(reports.flat()).toContain(path), { timeout: 10_000 });
      await new Promise((done) => setTimeout(done, 2_000));
      expect(reports.flat().filter((each) => each === path)).toHaveLength(1);
    } finally {
      watcher.close();
    }
  });
});
