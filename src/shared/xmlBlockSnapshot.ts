/**
 * Portable Yjs XML element snapshots, canonical hashing, and reconstruction for exact block revert.
 */
import * as Y from "yjs";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../core/api";
import { keyedMarkOf } from "./markKeys";
import { isUserEditableAttr, isUserEditableMark } from "./noteContentOwnership";
import { readProposalAttribute, readProposalRef } from "./proposals";

export interface XmlTextRunSnapshot {
  text: string;
  marks?: Record<string, unknown>;
}

export interface XmlElementSnapshot {
  name: string;
  attrs: Record<string, unknown>;
  children: (XmlTextRunSnapshot | XmlElementSnapshot)[];
}

export type ProposalMatch = (ref: ProposalRef) => boolean;

const MASK_64 = 0xffff_ffff_ffff_ffffn;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalize(value[key]);
  }
  return out;
}

const stableJson = (value: unknown): string => JSON.stringify(canonicalize(value));

function hash64(text: string, seed: bigint, prime: bigint): string {
  let h = seed;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & MASK_64;
  }
  return h.toString(16).padStart(16, "0");
}

/** Deterministic portable 128-bit + length fingerprint of a canonical block snapshot. */
export function snapshotHash(snap: XmlElementSnapshot): string {
  const json = stableJson(snap);
  return `${json.length}:${hash64(json, 0xcbf29ce484222325n, 0x100000001b3n)}:${hash64(
    json,
    0x9e3779b97f4a7c15n,
    0xbf58476d1ce4e5b9n,
  )}`;
}

function isXmlTextRunSnapshot(value: unknown): value is XmlTextRunSnapshot {
  if (!isRecord(value) || typeof value.text !== "string") return false;
  return value.marks === undefined || isRecord(value.marks);
}

export function isXmlElementSnapshot(value: unknown): value is XmlElementSnapshot {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name !== "" &&
    isRecord(value.attrs) &&
    Array.isArray(value.children) &&
    value.children.every((child) => isXmlTextRunSnapshot(child) || isXmlElementSnapshot(child))
  );
}

function matchingRef(raw: unknown, match: ProposalMatch | undefined): boolean {
  if (!match) return false;
  const ref = readProposalRef(raw);
  return ref !== null && match(ref);
}

/**
 * Snapshots one `Y.XmlElement`, optionally reversing matching proposal marks to their pre-accept
 * state. When `editableOnly` is true, drops app-owned marks and attributes per
 * `noteContentOwnership.ts` so comparisons reflect only what a person can change.
 */
export function snapshotXmlElement(
  element: Y.XmlElement,
  match?: ProposalMatch,
  { editableOnly = false }: { editableOnly?: boolean } = {},
): XmlElementSnapshot | null {
  const rawAttrs = element.getAttributes();
  const attrs: Record<string, unknown> = {};
  for (const key of Object.keys(rawAttrs).sort()) {
    if (key === PROPOSAL_ATTRIBUTE && match) {
      const attr = readProposalAttribute(rawAttrs[key]);
      if (attr && match(attr)) {
        if (attr.kind === "insert") return null;
        continue;
      }
    }
    if (editableOnly && !isUserEditableAttr(element.nodeName, key)) continue;
    const val = rawAttrs[key];
    if (val !== undefined) attrs[key] = canonicalize(val);
  }
  const children: (XmlTextRunSnapshot | XmlElementSnapshot)[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      const delta: unknown = child.toDelta();
      if (!Array.isArray(delta)) return null;
      for (const op of delta) {
        if (!isRecord(op) || typeof op.insert !== "string") return null;
        const rawMarks = isRecord(op.attributes) ? op.attributes : undefined;
        if (
          rawMarks &&
          Object.entries(rawMarks).some(
            ([key, val]) => keyedMarkOf(key) === PROPOSAL_INSERT_MARK && matchingRef(val, match),
          )
        ) {
          continue;
        }
        let marks: Record<string, unknown> | undefined;
        if (rawMarks) {
          const cleaned: Record<string, unknown> = {};
          for (const key of Object.keys(rawMarks).sort()) {
            if (keyedMarkOf(key) === PROPOSAL_DELETE_MARK && matchingRef(rawMarks[key], match)) {
              continue;
            }
            if (editableOnly && !isUserEditableMark(key)) continue;
            if (rawMarks[key] !== undefined) cleaned[key] = canonicalize(rawMarks[key]);
          }
          if (Object.keys(cleaned).length > 0) marks = cleaned;
        }
        const prev = children.at(-1);
        if (
          prev &&
          "text" in prev &&
          stableJson(prev.marks ?? null) === stableJson(marks ?? null)
        ) {
          prev.text += op.insert;
        } else {
          children.push(marks ? { text: op.insert, marks } : { text: op.insert });
        }
      }
    } else if (child instanceof Y.XmlElement) {
      const nestedAttr = match
        ? readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))
        : null;
      if (nestedAttr && match?.(nestedAttr) && nestedAttr.kind === "insert") continue;
      const snap = snapshotXmlElement(child, match, { editableOnly });
      if (!snap) return null;
      children.push(snap);
    } else {
      return null;
    }
  }
  return { name: element.nodeName, attrs, children };
}

function transitionMarks(
  prev: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!prev && !next) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(prev ?? {})) out[key] = null;
  for (const [key, val] of Object.entries(next ?? {})) out[key] = val;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Populates a freshly created `Y.XmlElement` from `snap`, clearing dropped Yjs text marks cleanly. */
export function populateXmlElement(target: Y.XmlElement, snap: XmlElementSnapshot): void {
  for (const [key, value] of Object.entries(snap.attrs)) {
    target.setAttribute(key, value as string);
  }
  let textNode: Y.XmlText | null = null;
  let prevMarks: Record<string, unknown> | undefined;
  for (const child of snap.children) {
    if ("text" in child) {
      if (!textNode) {
        textNode = new Y.XmlText();
        target.insert(target.length, [textNode]);
        prevMarks = undefined;
      }
      textNode.insert(textNode.length, child.text, transitionMarks(prevMarks, child.marks));
      prevMarks = child.marks;
    } else {
      textNode = null;
      prevMarks = undefined;
      const el = new Y.XmlElement(child.name);
      target.insert(target.length, [el]);
      populateXmlElement(el, child);
    }
  }
}
