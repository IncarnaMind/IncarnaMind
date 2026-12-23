/**
 * Files another program holds so that nobody reads them, as Windows answers an open then: they are
 * still there and tell their size. A test file mocks `node:fs` and `node:fs/promises` with these,
 * and keeps the held paths in a set of its own.
 */
type Held = ReadonlySet<string>;

const refused = (held: Held, path: unknown) =>
  held.has(String(path))
    ? Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" })
    : null;

export async function fsHolding(
  held: Held,
  importOriginal: () => Promise<typeof import("node:fs")>,
) {
  const real = await importOriginal();
  const { Readable } = await import("node:stream");
  const createReadStream = (...args: Parameters<typeof real.createReadStream>) => {
    const error = refused(held, args[0]);
    if (!error) return real.createReadStream(...args);
    return new Readable({ construct: (done) => done(error), read: () => undefined });
  };
  return { ...real, createReadStream };
}

export async function fsPromisesHolding(
  held: Held,
  importOriginal: () => Promise<typeof import("node:fs/promises")>,
) {
  const real = await importOriginal();
  const open = async (...args: Parameters<typeof real.open>) => {
    const error = refused(held, args[0]);
    if (error) throw error;
    return real.open(...args);
  };
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    const error = refused(held, args[0]);
    if (error) throw error;
    return real.readFile(...args);
  };
  return { ...real, open, readFile };
}
