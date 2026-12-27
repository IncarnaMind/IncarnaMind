import { mkdir, realpath, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { safeFileName, writeNewFile } from "../fileNames";
import type { Database } from "../storage";

/** Writes a downloaded file into `folder` under a name free there; returns its path. */
export async function writeSourceFile(
  folder: string,
  title: string,
  extension: ".pdf" | ".md",
  data: Uint8Array,
): Promise<string> {
  await mkdir(folder, { recursive: true });
  return join(
    folder,
    await writeNewFile(folder, `${safeFileName(title, "Untitled")}${extension}`, data),
  );
}

/** Removes a copy only when no stored record names it. */
export async function addSourceFile<T>(
  db: Database,
  path: string,
  folderId: string | null,
  add: (path: string, folderId: string | null, stored: (id: string) => void) => Promise<T | null>,
  onStored: (id: string) => void,
): Promise<T | null> {
  const removeIfUnclaimed = async () => {
    let claimed: boolean;
    try {
      const actualPath = await realpath(path);
      const columns = db.all<{ tableName: string; columnName: string }>(
        `SELECT t.name AS tableName, c.name AS columnName
         FROM sqlite_schema t JOIN pragma_table_info(t.name) c
         WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%'
           AND (c.name IN ('path', 'file', 'paths', 'files')
             OR substr(c.name, -5) IN ('_path', '_file')
             OR substr(c.name, -6) IN ('_paths', '_files'))`,
      );
      const relativePath = relative(dirname(dirname(path)), path);
      const actualRelative = relative(dirname(dirname(actualPath)), actualPath);
      const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const names = [
        path,
        actualPath,
        relativePath,
        actualRelative,
        relativePath.split(sep).join("/"),
        actualRelative.split(sep).join("/"),
      ];
      claimed = columns.some(({ tableName, columnName }) => {
        const column = quote(columnName);
        const list =
          columnName === "files" ||
          columnName === "paths" ||
          columnName.endsWith("_files") ||
          columnName.endsWith("_paths");
        const inside = list
          ? ` OR (${column} IS NOT NULL AND NOT json_valid(${column}))
              OR EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(${column}) THEN ${column} ELSE 'null' END) AS entry
              WHERE entry.type = 'text' AND entry.value IN (?, ?, ?, ?, ?, ?))`
          : "";
        return (
          db.get(
            `SELECT 1 FROM ${quote(tableName)} WHERE ${column} IN (?, ?, ?, ?, ?, ?)${inside} LIMIT 1`,
            list ? [...names, ...names] : names,
          ) !== undefined
        );
      });
    } catch (error) {
      console.error("Could not check who keeps the downloaded copy.", error);
      return;
    }
    if (!claimed) await rm(path, { force: true });
  };
  let result: T | null;
  try {
    result = await add(path, folderId, onStored);
  } catch (error) {
    await removeIfUnclaimed().catch((cleanup: unknown) => {
      console.error("Could not remove the downloaded copy after adding failed.", cleanup);
    });
    throw error;
  }
  if (result === null) await removeIfUnclaimed();
  return result;
}
