import type { CanvasFiles } from "../adapters";
import type { AgentCitation } from "../agents/citations";
import type { Canvas } from "../api";
import { isRecord } from "../errors";
import type { Database } from "../storage";
import type { MarkerWords } from "./markers";

/** A file of a version, as the HTML refers to it by `name`. */
export interface CanvasFileRecord {
  name: string;
  hash: string;
  type: string;
  size: number;
}

/** A Citation a version's text cites, as IncarnaMind minted it for the agent. */
export type CanvasCitation = Omit<AgentCitation, "pairingId">;

/** A Canvas with the pairing that published it, by which a Canvas in no Folder is reached. */
export interface StoredCanvas extends Canvas {
  pairingId: string;
}

export interface CanvasVersion {
  number: number;
  title: string;
  html: string;
  files: CanvasFileRecord[];
  citations: CanvasCitation[];
}

/** Why a file an agent named was left out of a version. */
export type FileRefusal =
  | "unreadable"
  | "too-large"
  | "type"
  | "name"
  | "same-name"
  | "too-many"
  | "total";

export interface RefusedFile {
  path: string;
  why: FileRefusal;
}

export interface CanvasesOptions {
  db: Database;
  /** Absent: this host keeps no Canvases, and publishing one is refused. */
  files?: CanvasFiles;
  now(): string;
  newId(): string;
  changed(canvases: Canvas[]): void;
  /** How a version's markers read, from its Citations as they are now. */
  markerWords(citations: readonly CanvasCitation[]): MarkerWords;
}

export interface CanvasRow {
  id: string;
  title: string;
  folder_id: string | null;
  pairing_id: string;
  agent: string;
  version: number | bigint;
  created_at: string;
  published_at: string;
}

export interface VersionRow {
  number: number | bigint;
  title: string;
  html_hash: string;
  files: string;
  citations: string;
}

export interface VersionInfoRow {
  number: number | bigint;
  title: string;
  agent: string | null;
  restored_from: number | bigint | null;
  created_at: string;
}

export const toCanvas = (row: CanvasRow): StoredCanvas => ({
  id: row.id,
  title: row.title,
  folderId: row.folder_id,
  agent: row.agent,
  version: Number(row.version),
  createdAt: row.created_at,
  updatedAt: row.published_at,
  pairingId: row.pairing_id,
});

export const listOf = <T>(json: string, keep: (value: unknown) => value is T): T[] => {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter(keep) : [];
  } catch {
    return [];
  }
};

export const isFile = (each: unknown): each is CanvasFileRecord =>
  isRecord(each) &&
  typeof each.name === "string" &&
  typeof each.hash === "string" &&
  typeof each.type === "string" &&
  typeof each.size === "number";

export const isCitation = (each: unknown): each is CanvasCitation =>
  isRecord(each) &&
  typeof each.token === "string" &&
  typeof each.documentId === "string" &&
  typeof each.quote === "string";

export const hashesOf = (rows: readonly { html_hash: string; files: string }[]) =>
  new Set(rows.flatMap((row) => [row.html_hash, ...listOf(row.files, isFile).map((f) => f.hash)]));

export const frameHost = () =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
