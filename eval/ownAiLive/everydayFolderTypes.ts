import type { SheetInput } from "../../tests/helpers/office";

export type EverydayFolderDocContent =
  | { readonly kind: "markdown"; readonly markdown: string }
  | {
      readonly kind: "docx";
      readonly header: string;
      readonly blocks: readonly { readonly text: string; readonly heading?: 1 | 2 }[];
    }
  | {
      readonly kind: "pdf";
      readonly pages: readonly { readonly title: string; readonly paragraphs: readonly string[] }[];
    }
  | { readonly kind: "xlsx"; readonly sheets: readonly SheetInput[] };
