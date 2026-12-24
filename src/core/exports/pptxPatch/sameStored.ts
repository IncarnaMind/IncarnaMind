import type { ZipArchive } from "../../documents/formats/zip";

/** Whether both packages hold the part `name` with the same stored bytes. */
export function sameStored(a: ZipArchive, b: ZipArchive, name: string): boolean {
  const x = a.raw(name);
  const y = b.raw(name);
  return (
    x !== undefined &&
    y !== undefined &&
    x.crc32 === y.crc32 &&
    x.size === y.size &&
    Buffer.from(x.data).equals(Buffer.from(y.data))
  );
}
