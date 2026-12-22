/**
 * Where the links and embeds of a note in an Obsidian vault lead (#576): to the Document Obsidian's
 * shortest path picks, or the picture it would show.
 */
import type { DocumentKind, ResolvedVaultLink, VaultLinkRequest } from "../api";
import type { Database } from "../storage";
import {
  embeddedPicture,
  findVaultImage,
  isVaultImage,
  pathInVault,
  realInVault,
  targetInVault,
  type VaultPlace,
  vaultPlaceOf,
} from "./obsidianVaultImages";
import { documentDataStamp } from "./searchCatalog";

const foldVaultPath = (value: string): string => value.normalize("NFC").toLocaleLowerCase("en-US");
const PDF_PAGE_RE = /(?:^|&)page=(\d+)(?:&|$)/i;
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);
const stripMd = (name: string): string => name.replace(/\.(?:md|markdown)$/i, "");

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
  const lookup = (rel: string) => {
    const folded = foldVaultPath(rel);
    return byRel.get(folded) ?? byRel.get(`${folded}.md`) ?? byRel.get(`${folded}.markdown`);
  };
  return (sourceDir: string, rawTarget: string): Candidate | undefined => {
    const normalized = rawTarget.replaceAll("\\", "/").replace(/\/+$/, "");
    const relFromSource = targetInVault(sourceDir, normalized);
    if (relFromSource === null) return undefined;
    const local = lookup(relFromSource);
    if (local || normalized.startsWith("./") || normalized.startsWith("../")) return local;
    if (normalized.includes("/")) {
      const fromRoot = targetInVault("", normalized);
      if (fromRoot === null) return undefined;
      const rooted = lookup(fromRoot);
      if (rooted) return rooted;
      const foldedRoot = foldVaultPath(fromRoot);
      const suffixes = [`/${foldedRoot}`, `/${foldedRoot}.md`, `/${foldedRoot}.markdown`];
      return candidates
        .filter((c) => suffixes.some((s) => c.foldedRel.endsWith(s)))
        .sort(compareCandidates)[0];
    }
    const folded = foldVaultPath(normalized);
    return byBase.get(folded)?.[0] ?? byStem.get(folded)?.[0];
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

/** Resolves a note's links against its vault's Documents, listed again only when the Library changed. */
export function createVaultLinkResolver(db: Database) {
  const cache = new Map<string, { stamp: string; find: ReturnType<typeof buildVaultIndex> }>();

  function documentsOf(linkedFolderId: string, vaultRoot: string) {
    const key = `${linkedFolderId}\0${vaultRoot}`;
    const stamp = documentDataStamp(db);
    const cached = cache.get(key);
    if (cached?.stamp === stamp) return cached.find;
    const rows = db.all<{ id: string; kind: DocumentKind; relative_path: string; path: string }>(
      `SELECT id, kind, relative_path, path FROM documents
       WHERE linked_folder_id = ? AND relative_path IS NOT NULL AND deleted_at IS NULL
         AND file_status <> 'missing' AND (kind <> 'markdown' OR vault_root = ?)`,
      [linkedFolderId, vaultRoot],
    );
    const candidates = rows.flatMap((row): Candidate[] => {
      const rel = pathInVault(vaultRoot, row.relative_path);
      if (rel === null) return [];
      return [
        {
          id: row.id,
          kind: row.kind,
          relInVault: rel,
          foldedRel: foldVaultPath(rel),
          absPath: row.path,
          depth: rel.split("/").length - 1,
        },
      ];
    });
    const find = buildVaultIndex(candidates);
    cache.set(key, { stamp, find });
    return find;
  }

  return async function resolve(
    documentId: string,
    requests: readonly VaultLinkRequest[],
  ): Promise<ResolvedVaultLink[]> {
    const vault = await vaultPlaceOf(db, documentId);
    if (!vault) return requests.map(() => ({ kind: "unresolved" }));
    const find = documentsOf(vault.linkedFolderId, vault.vaultRoot);

    async function resolveOne(
      request: VaultLinkRequest,
      place: VaultPlace,
    ): Promise<ResolvedVaultLink | null> {
      const target = request.target.trim();
      if (target === "" && !request.embed && request.subpath) {
        return { kind: "document", documentId, ...parseSubpath("markdown", request.subpath) };
      }
      if (request.embed && isVaultImage(target)) {
        return (await findVaultImage(place, target)) === null
          ? null
          : { kind: "image", picture: embeddedPicture(place, target) };
      }
      const match = find(place.noteFolder, target);
      if (!match || !(await realInVault(place, match.absPath))) return null;
      return {
        kind: "document",
        documentId: match.id,
        ...parseSubpath(match.kind, request.subpath),
      };
    }

    const results: ResolvedVaultLink[] = [];
    for (const request of requests) {
      results.push((await resolveOne(request, vault)) ?? { kind: "unresolved" });
    }
    return results;
  };
}
