import type { LiveDocument } from "../../shared/citations";
import type { WindowedPassage } from "../documents/search";
import type { AnswerDocuments } from "./citations";
import type { SizedDocument } from "./coverage";
import type { ListedDocuments } from "./prompt";

export function modelTranscriptNames(
  id: string | null | undefined,
  label: string | undefined,
  names: () => readonly LiveDocument[],
) {
  const passage = (item: WindowedPassage): WindowedPassage =>
    label && item.documentId === id ? { ...item, documentName: label } : item;
  const name = (text: string, original?: string): string => {
    if (!label || !id) return text;
    return original ? text.replaceAll(original, () => label) : label;
  };
  const originalName = () => names().find((doc) => doc.id === id)?.name;
  return {
    passage,
    sized: (item: SizedDocument): SizedDocument =>
      label && item.id === id ? { ...item, name: label, title: null } : item,
    listed: (items: ListedDocuments & { webPages: string[] }) => {
      if (!label || !id || items.names.length === 0) return items;
      const original = originalName();
      return { ...items, names: items.names.map((item) => name(item, original)) };
    },
    named: <T extends { name: string }>(items: readonly T[]): readonly T[] => {
      if (!label || !id || items.length === 0) return items;
      const original = originalName();
      return items.map((item) => ({ ...item, name: name(item.name, original) }));
    },
    scoped: (documents: AnswerDocuments): AnswerDocuments => {
      if (!label || !id) return documents;
      return {
        ...documents,
        search: async (...args) => (await documents.search(...args)).map(passage),
        passage: (passageId) => {
          const found = documents.passage?.(passageId);
          return found ? passage(found) : null;
        },
        passagesBetween: (...args) => (documents.passagesBetween?.(...args) ?? []).map(passage),
        passagesCovering: (...args) => (documents.passagesCovering?.(...args) ?? []).map(passage),
        callOf: (documentId) => {
          const call = documents.callOf?.(documentId) ?? null;
          return call && documentId === id ? { ...call, note: label } : call;
        },
        documentNamed: (asked) => {
          if (asked.trim().toLocaleLowerCase() !== label.toLocaleLowerCase())
            return documents.documentNamed?.(asked) ?? null;
          const original = originalName();
          return original && documents.documentNamed?.(original) === id ? id : null;
        },
      };
    },
  };
}

export function nameMeetingPassages(passages: WindowedPassage[], name?: string): WindowedPassage[] {
  return name ? passages.map((passage) => ({ ...passage, documentName: name })) : passages;
}

export function nameContextDocuments(
  documents: readonly LiveDocument[],
  id: string | null | undefined,
  label?: string,
): readonly LiveDocument[] {
  return label && id
    ? documents.map((document) => (document.id === id ? { ...document, name: label } : document))
    : documents;
}
