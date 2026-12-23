/** A handed-over file and its versions as the tables hold them (#3412). */
import type { HandedFile, HandedFileVersion } from "../api";

/** A handed-over file with the pairing that handed it, by which one in no Folder is reached. */
export interface StoredHandedFile extends HandedFile {
  pairingId: string;
  /**
   * The path it was handed over from: where the file is, links in its folders followed (#3499); an
   * item handed over before then keeps the path the agent named. It hands the same file over again
   * by it, and a Linked folder's scan knows the file by it.
   */
  path: string;
}

/** A version as kept: its copy in the data folder, relative to it, and how far it got. */
export interface StoredHandedVersion extends HandedFileVersion {
  id: string;
  file: string;
  /** Why no Note could be made of it; null while it is made, or once it is. */
  unread: string | null;
  /** When its own check ended; null until it has. */
  checkedAt: string | null;
  /** Read again from where the agent handed it over, changed there since (#5002): nobody handed it over. */
  fromDisk: boolean;
}

export interface FileRow {
  id: string;
  title: string;
  kind: string;
  path: string;
  folder_id: string | null;
  pairing_id: string;
  agent: string;
  document_id: string | null;
  created_at: string;
  updated_at: string;
  version: number | bigint | null;
}

export interface VersionRow {
  id: string;
  number: number | bigint;
  content_hash: string;
  size: number | bigint;
  file: string;
  mind_id: string | null;
  unread: string | null;
  checked_at: string | null;
  agent: string;
  from_disk: number | bigint;
  created_at: string;
}

export const VERSION_COLUMNS =
  "id, number, content_hash, size, file, mind_id, unread, checked_at, agent, from_disk, created_at";

export const LIVE = `f.id, f.title, f.kind, f.path, f.folder_id, f.pairing_id, f.agent, f.document_id,
  f.created_at, f.updated_at,
  (SELECT max(v.number) FROM agent_file_versions v WHERE v.file_id = f.id AND v.deleted_at IS NULL)
    AS version
  FROM agent_files f WHERE f.deleted_at IS NULL`;

const KINDS: readonly HandedFile["kind"][] = ["pptx", "xlsx", "docx", "pdf"];

export const toFile = (row: FileRow): StoredHandedFile => ({
  id: row.id,
  title: row.title,
  kind: KINDS.find((kind) => kind === row.kind) ?? "pdf",
  folderId: row.folder_id,
  agent: row.agent,
  documentId: row.document_id,
  version: Number(row.version ?? 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  pairingId: row.pairing_id,
  path: row.path,
});

export const toVersion = (row: VersionRow): StoredHandedVersion => ({
  id: row.id,
  number: Number(row.number),
  contentHash: row.content_hash,
  size: Number(row.size),
  file: row.file,
  mindId: row.mind_id,
  unread: row.unread,
  checkedAt: row.checked_at,
  agent: row.agent,
  fromDisk: Number(row.from_disk) === 1,
  createdAt: row.created_at,
});
