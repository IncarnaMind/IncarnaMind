import { realpath } from "node:fs/promises";
import type { DocumentKind, ResolvedVaultLink, VaultLinkRequest } from "../api";
import type { Database } from "../storage";
import { parentOf, pathIn } from "./files";
import {
  createVaultLinkCache,
  foldVaultPath,
  isInsideRealRoots,
  isVaultImageExt,
  scanVaultImages,
  type VaultLinkCache,
} from "./obsidianVaultImages";

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:(?:\/\/|\/|\\)/;
const SPECIAL_SCHEME_RE = /^(?:file|mailto|data|javascript|vbscript):/i;
const DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/;
const PDF_PAGE_RE = /(?:^|&)page=(\d+)(?:&|$)/i;

const depthOf = (rel: string): number => {
  let count = 0;
  for (const ch of rel) if (ch === "/") count++;
  return count;
};

const baseOf = (rel: string): string => {
  const slash = rel.lastIndexOf("/");
  return slash >= 0 ? rel.slice(slash + 1) : rel;
};

const stripMd = (name: string): string => name.replace(/\.(?:md|markdown)$/i, "");

function normalizeInVault(baseDir: string, rawTarget: string): string | null {
  if (
    rawTarget === "" ||
    rawTarget.includes("\0") ||
    rawTarget.startsWith("/") ||
    rawTarget.startsWith("\\") ||
    DRIVE_PATH_RE.test(rawTarget) ||
    URI_SCHEME_RE.test(rawTarget) ||
    SPECIAL_SCHEME_RE.test(rawTarget)
  ) {
    return null;
  }
  const segments = rawTarget.replaceAll("\\", "/").split("/");
  const stack = baseDir === "" ? [] : baseDir.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.length === 0 ? null : stack.join("/");
}

interface Candidate {
  id: string | null;
  kind: DocumentKind | "image-file";
  relInVault: string;
  foldedRel: string;
  absPath: string;
  depth: number;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.depth - b.depth ||
    a.relInVault.length - b.relInVault.length ||
    (a.foldedRel < b.foldedRel ? -1 : a.foldedRel > b.foldedRel ? 1 : 0)
  );
}

function relInsideVault(vaultRoot: string, relativePath: string): string | null {
  if (vaultRoot === "") return relativePath;
  const prefix = `${vaultRoot}/`;
  return relativePath.startsWith(prefix) ? relativePath.slice(prefix.length) : null;
}

class VaultIndex {
  private readonly byRel = new Map<string, Candidate>();
  private readonly byBase = new Map<string, Candidate[]>();
  private readonly byStem = new Map<string, Candidate[]>();
  private readonly all: Candidate[] = [];

  constructor(candidates: readonly Candidate[]) {
    for (const c of candidates) {
      this.all.push(c);
      this.byRel.set(c.foldedRel, c);
      const base = foldVaultPath(baseOf(c.relInVault));
      const baseList = this.byBase.get(base);
      if (baseList) baseList.push(c);
      else this.byBase.set(base, [c]);
      if (c.kind === "markdown") {
        const stem = foldVaultPath(stripMd(baseOf(c.relInVault)));
        const stemList = this.byStem.get(stem);
        if (stemList) stemList.push(c);
        else this.byStem.set(stem, [c]);
      }
    }
    for (const list of this.byBase.values()) list.sort(compareCandidates);
    for (const list of this.byStem.values()) {
      list.sort((a, b) => {
        const aMd = a.foldedRel.endsWith(".md") ? 0 : 1;
        const bMd = b.foldedRel.endsWith(".md") ? 0 : 1;
        return compareCandidates(a, b) || aMd - bMd;
      });
    }
  }

  private lookupRel(rel: string, allowMd: boolean): Candidate | undefined {
    const folded = foldVaultPath(rel);
    const exact = this.byRel.get(folded);
    if (exact) return exact;
    if (!allowMd) return undefined;
    return this.byRel.get(`${folded}.md`) ?? this.byRel.get(`${folded}.markdown`);
  }

  resolve(sourceDir: string, rawTarget: string, allowMd: boolean): Candidate | undefined {
    const normalized = rawTarget.replaceAll("\\", "/").replace(/\/+$/, "");
    const hasSlash = normalized.includes("/");
    const explicitRel = normalized.startsWith("./") || normalized.startsWith("../");
    const relFromSource = normalizeInVault(sourceDir, normalized);
    if (relFromSource === null) return undefined;

    const local = this.lookupRel(relFromSource, allowMd);
    if (local) return local;
    if (explicitRel) return undefined;

    if (hasSlash) {
      const fromRoot = normalizeInVault("", normalized);
      if (fromRoot === null) return undefined;
      const rooted = this.lookupRel(fromRoot, allowMd);
      if (rooted) return rooted;
      const foldedRoot = foldVaultPath(fromRoot);
      const suffixes = allowMd
        ? [`/${foldedRoot}`, `/${foldedRoot}.md`, `/${foldedRoot}.markdown`]
        : [`/${foldedRoot}`];
      return this.all
        .filter((c) => suffixes.some((suffix) => c.foldedRel.endsWith(suffix)))
        .sort(compareCandidates)[0];
    }

    const folded = foldVaultPath(normalized);
    return this.byBase.get(folded)?.[0] ?? (allowMd ? this.byStem.get(folded)?.[0] : undefined);
  }
}

function parseSubpath(
  kind: DocumentKind,
  subpath: string | undefined,
): { heading?: string; page?: number } {
  if (!subpath) return {};
  if (kind === "pdf") {
    const match = PDF_PAGE_RE.exec(subpath);
    const page = match ? Number(match[1]) : Number.NaN;
    return Number.isInteger(page) && page >= 1 ? { page } : {};
  }
  return kind === "markdown" && !subpath.startsWith("^") ? { heading: subpath } : {};
}

/**
 * Resolves wikilinks and embeds for one Obsidian vault Markdown Document using the vault's
 * indexed Documents (without reading any note files) plus realpath boundary checks (#576).
 */
export async function resolveVaultLinksForDocument(
  db: Database,
  documentId: string,
  requests: readonly VaultLinkRequest[],
  cache?: VaultLinkCache<VaultIndex>,
): Promise<ResolvedVaultLink[]> {
  if (requests.length === 0) return [];
  const doc = db.get<{
    id: string;
    kind: string;
    linked_folder_id: string | null;
    relative_path: string | null;
    vault_root: string | null;
  }>(
    `SELECT id, kind, linked_folder_id, relative_path, vault_root FROM documents
     WHERE id = ? AND deleted_at IS NULL`,
    [documentId],
  );
  if (
    doc?.kind !== "markdown" ||
    doc.vault_root === null ||
    doc.linked_folder_id === null ||
    doc.relative_path === null
  ) {
    return requests.map(() => ({ kind: "unresolved" }));
  }
  const linked = db.get<{ path: string }>(
    "SELECT path FROM linked_folders WHERE id = ? AND deleted_at IS NULL",
    [doc.linked_folder_id],
  );
  if (!linked) return requests.map(() => ({ kind: "unresolved" }));

  const vaultAbsRoot = doc.vault_root === "" ? linked.path : pathIn(linked.path, doc.vault_root);
  const sourceRel = relInsideVault(doc.vault_root, doc.relative_path);
  if (sourceRel === null) return requests.map(() => ({ kind: "unresolved" }));
  const sourceDir = parentOf(sourceRel);

  let entry = cache?.get(doc.linked_folder_id, doc.vault_root);
  if (!entry) {
    let realLinkedRoot: string;
    let realVaultRoot: string;
    try {
      [realLinkedRoot, realVaultRoot] = await Promise.all([
        realpath(linked.path),
        realpath(vaultAbsRoot),
      ]);
    } catch {
      return requests.map(() => ({ kind: "unresolved" }));
    }
    const rows = db.all<{ id: string; kind: string; relative_path: string | null; path: string }>(
      `SELECT id, kind, relative_path, path FROM documents
       WHERE linked_folder_id = ? AND deleted_at IS NULL AND file_status <> 'missing'`,
      [doc.linked_folder_id],
    );
    const candidates: Candidate[] = [];
    for (const row of rows) {
      if (row.relative_path === null) continue;
      const rel = relInsideVault(doc.vault_root, row.relative_path);
      if (rel === null) continue;
      candidates.push({
        id: row.id,
        kind: row.kind as DocumentKind,
        relInVault: rel,
        foldedRel: foldVaultPath(rel),
        absPath: row.path,
        depth: depthOf(rel),
      });
    }
    entry = { realLinkedRoot, realVaultRoot, docs: new VaultIndex(candidates), images: null };
    cache?.set(doc.linked_folder_id, doc.vault_root, entry);
  }
  const { realLinkedRoot, realVaultRoot, docs: docIndex } = entry;
  const loadImages = async (force = false): Promise<VaultIndex> => {
    if (!entry.images || force) {
      const scanned = await scanVaultImages(vaultAbsRoot);
      entry.images = new VaultIndex(
        scanned.map((img) => ({ id: null, kind: "image-file" as const, ...img })),
      );
    }
    return entry.images;
  };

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
      const fromDocs = docIndex.resolve(sourceDir, target, false);
      let match = fromDocs ?? (await loadImages()).resolve(sourceDir, target, false);
      if (!match) {
        results.push({ kind: "image-missing" });
        continue;
      }
      let safe = await isInsideRealRoots(match.absPath, realVaultRoot, realLinkedRoot);
      if (!safe && !fromDocs && cache) {
        match = (await loadImages(true)).resolve(sourceDir, target, false);
        safe = match
          ? await isInsideRealRoots(match.absPath, realVaultRoot, realLinkedRoot)
          : false;
      }
      results.push(
        safe && match ? { kind: "image", vaultPath: match.relInVault } : { kind: "unresolved" },
      );
      continue;
    }
    const match = docIndex.resolve(sourceDir, target, true);
    if (!match?.id || match.kind === "image-file") {
      results.push({ kind: "unresolved" });
      continue;
    }
    const safe = await isInsideRealRoots(match.absPath, realVaultRoot, realLinkedRoot);
    results.push(
      safe
        ? { kind: "document", documentId: match.id, ...parseSubpath(match.kind, req.subpath) }
        : { kind: "unresolved" },
    );
  }
  return results;
}

/** Stateful Obsidian vault link resolver backed by an in-memory per-vault cache (#576). */
export function createVaultLinkResolver(db: Database) {
  const cache = createVaultLinkCache<VaultIndex>();
  return {
    resolve: (documentId: string, requests: readonly VaultLinkRequest[]) =>
      resolveVaultLinksForDocument(db, documentId, requests, cache),
    invalidateFolder: (linkedFolderId: string | null | undefined) => {
      if (linkedFolderId) cache.invalidateFolder(linkedFolderId);
    },
    clear: () => cache.clear(),
  };
}
