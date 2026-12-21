/**
 * Obsidian vault wikilink & embed resolution (#576) using Obsidian's shortest-path rule for
 * Documents and direct attachment-folder lookup for embedded images (no vault-wide disk scan).
 */
import { realpath } from "node:fs/promises";
import type { DocumentKind, ResolvedVaultLink, VaultLinkRequest } from "../api";
import type { Database } from "../storage";
import { parentOf, pathIn } from "./files";
import {
  findVaultImage,
  foldVaultPath,
  isInsideRealRoots,
  isVaultImageExt,
  normalizeInVault,
  readAttachmentFolder,
} from "./obsidianVaultImages";
import { documentDataStamp } from "./searchCatalog";

export { openDocumentPicture } from "./obsidianVaultImages";

const PDF_PAGE_RE = /(?:^|&)page=(\d+)(?:&|$)/i;
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);
const stripMd = (name: string): string => name.replace(/\.(?:md|markdown)$/i, "");
const relInsideVault = (vaultRoot: string, rel: string): string | null =>
  vaultRoot === "" ? rel : rel.startsWith(`${vaultRoot}/`) ? rel.slice(vaultRoot.length + 1) : null;

interface Candidate {
  id: string;
  kind: DocumentKind;
  relInVault: string;
  foldedRel: string;
  absPath: string;
  depth: number;
}

const compareCandidates = (a: Candidate, b: Candidate): number =>
  a.depth - b.depth ||
  a.relInVault.length - b.relInVault.length ||
  (a.foldedRel < b.foldedRel ? -1 : a.foldedRel > b.foldedRel ? 1 : 0);

function buildVaultIndex(candidates: readonly Candidate[]) {
  const byRel = new Map<string, Candidate>();
  const byBase = new Map<string, Candidate[]>();
  const byStem = new Map<string, Candidate[]>();
  const push = (map: Map<string, Candidate[]>, key: string, item: Candidate) => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };
  for (const c of candidates) {
    byRel.set(c.foldedRel, c);
    push(byBase, foldVaultPath(baseOf(c.relInVault)), c);
    if (c.kind === "markdown") push(byStem, foldVaultPath(stripMd(baseOf(c.relInVault))), c);
  }
  for (const list of byBase.values()) list.sort(compareCandidates);
  for (const list of byStem.values()) {
    list.sort(
      (a, b) =>
        compareCandidates(a, b) ||
        (a.foldedRel.endsWith(".md") ? 0 : 1) - (b.foldedRel.endsWith(".md") ? 0 : 1),
    );
  }
  const lookup = (rel: string, allowMd: boolean) => {
    const folded = foldVaultPath(rel);
    return (
      byRel.get(folded) ??
      (allowMd ? (byRel.get(`${folded}.md`) ?? byRel.get(`${folded}.markdown`)) : undefined)
    );
  };
  return (sourceDir: string, rawTarget: string, allowMd: boolean): Candidate | undefined => {
    const normalized = rawTarget.replaceAll("\\", "/").replace(/\/+$/, "");
    const relFromSource = normalizeInVault(sourceDir, normalized);
    if (relFromSource === null) return undefined;
    const local = lookup(relFromSource, allowMd);
    if (local || normalized.startsWith("./") || normalized.startsWith("../")) return local;
    if (normalized.includes("/")) {
      const fromRoot = normalizeInVault("", normalized);
      if (fromRoot === null) return undefined;
      const rooted = lookup(fromRoot, allowMd);
      if (rooted) return rooted;
      const foldedRoot = foldVaultPath(fromRoot);
      const suffixes = allowMd
        ? [`/${foldedRoot}`, `/${foldedRoot}.md`, `/${foldedRoot}.markdown`]
        : [`/${foldedRoot}`];
      return candidates
        .filter((c) => suffixes.some((s) => c.foldedRel.endsWith(s)))
        .sort(compareCandidates)[0];
    }
    const folded = foldVaultPath(normalized);
    return byBase.get(folded)?.[0] ?? (allowMd ? byStem.get(folded)?.[0] : undefined);
  };
}

function parseSubpath(kind: DocumentKind, subpath: string | undefined) {
  if (!subpath) return {};
  if (kind === "pdf") {
    const page = Number(PDF_PAGE_RE.exec(subpath)?.[1]);
    return Number.isSafeInteger(page) && page >= 1 ? { page } : {};
  }
  if (kind === "markdown" && !subpath.startsWith("^")) {
    const heading = subpath.split("#").at(-1)?.trim();
    return heading ? { heading } : {};
  }
  return {};
}

interface CacheEntry {
  stamp: string;
  realLinkedRoot: string;
  realVaultRoot: string;
  attachmentFolder: string | null;
  resolveDoc: ReturnType<typeof buildVaultIndex>;
}

/** Stateful Obsidian vault link resolver backed by a stamp-checked per-vault cache (#576). */
export function createVaultLinkResolver(db: Database) {
  const cache = new Map<string, CacheEntry>();

  const invalidateFolder = (linkedFolderId: string | null | undefined) => {
    if (!linkedFolderId) return;
    for (const key of cache.keys()) if (key.startsWith(`${linkedFolderId}\0`)) cache.delete(key);
  };

  async function resolve(
    documentId: string,
    requests: readonly VaultLinkRequest[],
  ): Promise<ResolvedVaultLink[]> {
    if (requests.length === 0) return [];
    const unresolved = () => requests.map((): ResolvedVaultLink => ({ kind: "unresolved" }));
    const doc = db.get<{
      id: string;
      kind: string;
      linked_folder_id: string | null;
      relative_path: string | null;
      vault_root: string | null;
    }>(
      "SELECT id, kind, linked_folder_id, relative_path, vault_root FROM documents WHERE id = ? AND deleted_at IS NULL",
      [documentId],
    );
    if (
      doc?.kind !== "markdown" ||
      doc.vault_root === null ||
      !doc.linked_folder_id ||
      !doc.relative_path
    ) {
      return unresolved();
    }
    const linked = db.get<{ path: string }>(
      "SELECT path FROM linked_folders WHERE id = ? AND deleted_at IS NULL",
      [doc.linked_folder_id],
    );
    const sourceRel = linked ? relInsideVault(doc.vault_root, doc.relative_path) : null;
    if (!linked || sourceRel === null) return unresolved();

    const vaultAbsRoot = doc.vault_root === "" ? linked.path : pathIn(linked.path, doc.vault_root);
    const sourceDir = parentOf(sourceRel);
    const cacheKey = `${doc.linked_folder_id}\0${doc.vault_root}`;
    const stamp = documentDataStamp(db);
    let entry = cache.get(cacheKey);
    if (!entry || entry.stamp !== stamp) {
      let realLinkedRoot: string;
      let realVaultRoot: string;
      try {
        [realLinkedRoot, realVaultRoot] = await Promise.all([
          realpath(linked.path),
          realpath(vaultAbsRoot),
        ]);
      } catch {
        return unresolved();
      }
      const rows = db.all<{ id: string; kind: string; relative_path: string | null; path: string }>(
        `SELECT id, kind, relative_path, path FROM documents
         WHERE linked_folder_id = ? AND deleted_at IS NULL AND file_status <> 'missing'
           AND (kind <> 'markdown' OR vault_root = ?)`,
        [doc.linked_folder_id, doc.vault_root],
      );
      const candidates: Candidate[] = [];
      for (const row of rows) {
        const rel =
          row.relative_path === null ? null : relInsideVault(doc.vault_root, row.relative_path);
        if (rel !== null) {
          candidates.push({
            id: row.id,
            kind: row.kind as DocumentKind,
            relInVault: rel,
            foldedRel: foldVaultPath(rel),
            absPath: row.path,
            depth: rel.split("/").length - 1,
          });
        }
      }
      const attachmentFolder = entry
        ? entry.attachmentFolder
        : await readAttachmentFolder(vaultAbsRoot);
      entry = {
        stamp,
        realLinkedRoot,
        realVaultRoot,
        attachmentFolder,
        resolveDoc: buildVaultIndex(candidates),
      };
      cache.set(cacheKey, entry);
    }

    const results: ResolvedVaultLink[] = [];
    for (const req of requests) {
      const target = req.target.trim();
      if (target === "") {
        results.push(
          !req.embed && req.subpath
            ? { kind: "document", documentId: doc.id, ...parseSubpath("markdown", req.subpath) }
            : { kind: "unresolved" },
        );
        continue;
      }
      if (normalizeInVault(sourceDir, target) === null) {
        results.push({ kind: "unresolved" });
        continue;
      }
      if (req.embed && isVaultImageExt(target)) {
        const vaultPath = await findVaultImage(
          vaultAbsRoot,
          entry.realVaultRoot,
          entry.realLinkedRoot,
          sourceDir,
          target,
          entry.attachmentFolder,
        );
        results.push(vaultPath ? { kind: "image", vaultPath } : { kind: "unresolved" });
        continue;
      }
      const match = entry.resolveDoc(sourceDir, target, true);
      if (
        !match ||
        !(await isInsideRealRoots(match.absPath, entry.realVaultRoot, entry.realLinkedRoot))
      ) {
        results.push({ kind: "unresolved" });
        continue;
      }
      results.push({
        kind: "document",
        documentId: match.id,
        ...parseSubpath(match.kind, req.subpath),
      });
    }
    return results;
  }

  return { resolve, invalidateFolder, clear: () => cache.clear() };
}
