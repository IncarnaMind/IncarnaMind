import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createSourceFolder } from "../helpers/documents";

const opens = vi.hoisted(() => ({ count: 0, shrunk: false }));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      opens.count += 1;
      const handle = await real.open(...args);
      if (!opens.shrunk) return handle;
      // As if an editor cut the file to nothing after it was looked at: every read finds no bytes.
      return Object.assign(Object.create(handle), {
        read: async (buffer: Buffer) => ({ bytesRead: 0, buffer }),
        close: () => handle.close(),
      });
    },
  };
});

const { lookAt } = await import("../../src/core/documents/settle");

test("a PDF cut short while its end is read is unfinished, after one read (#4407)", async () => {
  const path = join(await createSourceFolder(), "Saving.pdf");
  await writeFile(path, `%PDF-1.7\n${"\n".repeat(200_000)}`);
  opens.shrunk = true;
  opens.count = 0;
  const looked = await Promise.race([
    lookAt(path),
    new Promise<"stuck">((done) => setTimeout(() => done("stuck"), 2_000)),
  ]);
  expect(looked).toMatchObject({ finished: false });
  expect(opens.count).toBe(1);
});
