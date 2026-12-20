import { isListedMind } from "../../../shared/listedMinds";
import { noteWriterOf } from "../../../shared/noteWriter";
import { ALL_SHARED_ID, type Mind, NOT_IN_A_FOLDER_ID } from "../../api";
import type { RunGrant } from "../askedChecks";
import type { AgentAccessDeps } from "./deps";
import type { AdmittedPairing, Lent } from "./noteTypes";

type ReachDeps = Pick<
  AgentAccessDeps,
  | "folders"
  | "wallOf"
  | "foldersInScope"
  | "foldersInside"
  | "mindBlocks"
  | "duplicatedFrom"
  | "exampleNotes"
  | "lent"
  | "handedPairing"
>;

const NOTHING_LENT: Lent = { mindIds: new Set(), documentIds: [] };

type LendDeps = Pick<
  AgentAccessDeps,
  "exampleNotes" | "exampleDocuments" | "requests" | "minds" | "folders" | "wallOf" | "documentsIn"
>;

/**
 * The examples the User lent a pairing by asking it in one (#3791), the one rule for what a lend
 * reaches: an example's Note and its own Documents, never a Transcript (`documentsForPairing`).
 * Lent are the Note a run was started from (its input, or a Check pressed in it) while that run
 * lasts, each Note a request the pairing keeps names, and `askedIn`, the Note the User is about to
 * ask it in. No share of Folders reaches an example in no Folder; asking in it is what shares it.
 * An example the User moved behind a work wall, or its Documents there, is never lent: a wall is
 * shared only on its own. A pairing given no Folders reads nothing, so it is lent nothing.
 */
export function lentExamples(
  deps: LendDeps,
  pairing: Pick<AdmittedPairing, "id" | "folderIds">,
  { grant, askedIn = null }: { grant?: RunGrant; askedIn?: string | null } = {},
): Lent {
  if (pairing.folderIds.length === 0) return NOTHING_LENT;
  const examples = deps.exampleNotes();
  if (examples.length === 0) return NOTHING_LENT;
  const front =
    grant?.kind === "conversation"
      ? grant.front.mindId
      : grant?.kind === "check"
        ? (grant.reply?.scopeMindId ?? grant.mindId)
        : null;
  const walled = (folderId: string | null) => folderId !== null && deps.wallOf(folderId) !== null;
  const folderOf = new Map(deps.minds().map((mind) => [mind.id, mind.folderId]));
  const asked = examples.filter(
    (mindId) =>
      !walled(folderOf.get(mindId) ?? null) &&
      (mindId === front ||
        mindId === askedIn ||
        deps.requests.forMind(mindId).some((request) => request.pairingId === pairing.id)),
  );
  if (asked.length === 0) return NOTHING_LENT;
  const walls = deps
    .folders()
    .filter((folder) => walled(folder.id))
    .map((folder) => folder.id);
  const behindWalls = new Set(walls.length === 0 ? [] : deps.documentsIn(walls));
  return {
    mindIds: new Set(asked),
    documentIds: asked
      .flatMap((mindId) => deps.exampleDocuments(mindId) ?? [])
      .filter((documentId) => !behindWalls.has(documentId)),
  };
}

/** The pairing was given all of the User's Documents and Notes, those added later too (#3544). */
export const sharesAll = (pairing: Pick<AdmittedPairing, "folderIds">): boolean =>
  pairing.folderIds.includes(ALL_SHARED_ID);

/**
 * Everything a pairing reaches, by Folder (#3394): each Folder it was granted, as walls allow, with
 * the Folders inside it up to the next wall, and `NOT_IN_A_FOLDER_ID` when it was granted that.
 * Given all, every Folder outside a wall now, and `NOT_IN_A_FOLDER_ID` (#3544). Its Documents and
 * its Notes are those in these Folders, and a meeting goes with its Note.
 */
export function reachedFolders(deps: ReachDeps, pairing: AdmittedPairing): Set<string> {
  if (sharesAll(pairing)) {
    return new Set([
      ...deps
        .folders()
        .filter((folder) => deps.wallOf(folder.id) === null)
        .map((folder) => folder.id),
      NOT_IN_A_FOLDER_ID,
    ]);
  }
  return new Set(
    deps
      .foldersInScope(pairing.folderIds)
      .flatMap((id) => (id === NOT_IN_A_FOLDER_ID ? [id] : deps.foldersInside(id))),
  );
}

/**
 * The Folders a pairing's reach is named by, as the User granted them: given all, those of the
 * Folders it reaches that are inside none of them, a Folder inside one being part of it.
 */
export function grantedFolders(deps: ReachDeps, pairing: AdmittedPairing): string[] {
  if (!sharesAll(pairing)) return deps.foldersInScope(pairing.folderIds);
  const reached = reachedFolders(deps, pairing);
  return deps
    .folders()
    .filter(
      (folder) =>
        reached.has(folder.id) && (folder.parentId === null || !reached.has(folder.parentId)),
    )
    .map((folder) => folder.id);
}

/**
 * Whether the pairing wrote this Mind, as `create_mind` records it in the Mind. A copy carries
 * the record, so it holds only for the Mind it names; one that names none, kept before records
 * did, holds for a Mind that is no copy, as a duplicate is the one way a Mind's content is
 * copied into another (#3364).
 */
export function pairingWrote(deps: ReachDeps, pairing: AdmittedPairing, mindId: string): boolean {
  const handed = deps.handedPairing?.(mindId);
  if (handed !== undefined && handed !== null) return handed === pairing.id;
  const writer = deps.mindBlocks(mindId, (blocks) =>
    blocks.doc ? noteWriterOf(blocks.doc) : null,
  );
  if (writer?.pairingId !== pairing.id) return false;
  return writer.mindId === undefined
    ? deps.duplicatedFrom(mindId) === null
    : writer.mindId === mindId;
}

/**
 * Whether `read_mind` reads this Mind for the pairing: an example the User lent it, in a Folder it
 * reaches, or in none when it wrote it there, or when it was given all and the Mind is no
 * example's. `reached`: the pairing's `reachedFolders`, when the caller has them.
 */
export const pairingReaches = (
  deps: ReachDeps,
  pairing: AdmittedPairing,
  mind: Mind,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean =>
  filedReach(deps, pairing, mind, reached) || deps.lent?.(pairing).mindIds.has(mind.id) === true;

/** Whether the pairing reaches this Mind by where the User filed it and what they shared, lent or not. */
export const filedReach = (
  deps: ReachDeps,
  pairing: AdmittedPairing,
  mind: Mind,
  reached: ReadonlySet<string>,
): boolean => {
  if (mind.folderId !== null) return reached.has(mind.folderId);
  if (!reached.has(NOT_IN_A_FOLDER_ID)) return false;
  return sharesAll(pairing)
    ? !deps.exampleNotes().includes(mind.id)
    : pairingWrote(deps, pairing, mind.id);
};

/**
 * The Documents filed in these Folders, of those the pairing reaches, a Transcript among them only
 * while the pairing reaches its Note: its words are its Note's (#3384, #3394). `reached`: the
 * pairing's `reachedFolders`, when the caller has them.
 */
export function documentsForPairing(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  folderIds: readonly string[],
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): string[] {
  const documentIds = deps.documentsIn(folderIds);
  const held = deps.noteTranscripts();
  if (held.length === 0) return documentIds;
  const minds = new Map(deps.minds().map((mind) => [mind.id, mind]));
  const apart = new Set(
    held
      .filter(({ mindId }) => {
        const mind = minds.get(mindId);
        // No Note it wrote is older than the pairing, which spares reading the others' records. A
        // lend never reaches a Transcript: its words are the User's, never the example's (#3791).
        return (
          !mind ||
          (mind.folderId === null && !sharesAll(pairing) && mind.createdAt < pairing.createdAt) ||
          !filedReach(deps, pairing, mind, reached)
        );
      })
      .map(({ documentId }) => documentId),
  );
  return documentIds.filter((id) => !apart.has(id));
}

/** The Documents a pairing reads: those its Folders hold, and those lent to it (`lentExamples`). */
export const documentsReadBy = (
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): Set<string> =>
  new Set([
    ...documentsForPairing(deps, pairing, [...reached], reached),
    ...(deps.lent?.(pairing).documentIds ?? []),
  ]);

/**
 * Resolves a deck (by `documentId` or a handed file's `fileId`) if the pairing reaches it:
 * - Ordinary source decks follow `documentsForPairing` (honoring Matter walls).
 * - Handed-over decks are reached ONLY by the pairing that handed them over AND only while
 *   the Document's current Folder placement stays inside the pairing's reached Folders (#149 S8).
 */
export function deckReachedByPairing(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  documentId: string,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): { id: string; name: string; kind: string; contentHash?: string } | null {
  const doc = deps.deckDocument?.(documentId) ?? null;
  if (!doc) return null;
  const info = {
    id: doc.id,
    name: doc.name,
    kind: doc.kind,
    ...(doc.contentHash !== undefined && { contentHash: doc.contentHash }),
  };
  if (doc.handed) {
    if (doc.handed.pairingId !== pairing.id) return null;
    const placementReached =
      doc.currentFolderIds.length > 0
        ? doc.currentFolderIds.every((folderId) => reached.has(folderId))
        : reached.has(NOT_IN_A_FOLDER_ID);
    return placementReached ? info : null;
  }
  if (
    deps.lent?.(pairing).documentIds.includes(doc.id) ||
    documentsForPairing(deps, pairing, [...reached], reached).includes(doc.id)
  ) {
    return info;
  }
  return null;
}

/**
 * Whether the User has a Folder, a Document or a Note the pairing doesn't reach (#3544): the one
 * thing an agent is told of what it wasn't given, never which, how many or of what kind. The
 * examples, Recently deleted and the files agents hand over count for nothing: no share reaches
 * them. A meeting's Transcript counts as its Note does.
 */
export function holdsMore(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean {
  if (deps.folders().some((folder) => !reached.has(folder.id))) return true;
  if (!reached.has(NOT_IN_A_FOLDER_ID)) {
    const transcripts = new Set(deps.noteTranscripts().map((each) => each.documentId));
    if (deps.documentsIn([NOT_IN_A_FOLDER_ID]).some((id) => !transcripts.has(id))) return true;
  }
  const examples = new Set(deps.exampleNotes());
  return deps
    .minds()
    .some(
      (mind) =>
        mind.folderId === null &&
        isListedMind(mind) &&
        !examples.has(mind.id) &&
        !pairingReaches(deps, pairing, mind, reached),
    );
}

/**
 * Whether live, un-walled built-in example Documents exist in the Library while this pairing
 * reaches no Documents of its own (#3918): lets the AI explain why the sidebar counts examples
 * without changing what is lent or triggering `notShared` (which sends the User to Settings).
 */
export function hasUnlentExamples(
  deps: AgentAccessDeps,
  pairing: AdmittedPairing,
  reached: ReadonlySet<string> = reachedFolders(deps, pairing),
): boolean {
  const examples = deps.exampleNotes();
  if (examples.length === 0) return false;
  if ((deps.lent?.(pairing).documentIds.length ?? 0) > 0) return false;
  if (documentsForPairing(deps, pairing, [...reached], reached).length > 0) return false;
  const walled = (folderId: string | null) => folderId !== null && deps.wallOf(folderId) !== null;
  const minds = new Map(deps.minds().map((mind) => [mind.id, mind]));
  const walls = deps
    .folders()
    .filter((folder) => walled(folder.id))
    .map((folder) => folder.id);
  const behindWalls = new Set(walls.length === 0 ? [] : deps.documentsIn(walls));
  for (const mindId of examples) {
    const mind = minds.get(mindId);
    if (!mind || walled(mind.folderId)) continue;
    const docs = (deps.exampleDocuments(mindId) ?? []).filter((id) => !behindWalls.has(id));
    if (docs.length > 0 && deps.documentsNamed(docs).length > 0) return true;
  }
  return false;
}

/**
 * `read`, its answer kept until the work that asked for it next waits: within one stretch of
 * synchronous work nothing it reads can change. For a connection's own reads, one pairing each.
 */
export function oncePerStretch<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let kept: { value: T } | null = null;
  return (...args) => {
    if (kept) return kept.value;
    const value = read(...args);
    kept = { value };
    queueMicrotask(() => {
      kept = null;
    });
    return value;
  };
}
