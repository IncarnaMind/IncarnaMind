/**
 * PDFs at an address the User added (#5152): kept as Find sources keeps a copy, in the same folder
 * and with the same record of where it came from and when, so one deleted permanently goes with them.
 */
import type { Document } from "../api";
import { WebPageError } from "../documents/web/errors";
import type { FetchedPdf } from "../documents/web/fetch";
import type { Database } from "../storage";
import { addSourceFile, writeSourceFile } from "./sourceFiles";
import { documentFoundAt, recordFoundSource } from "./store";

export interface AddressPdfsOptions {
  db: Database;
  now: () => string;
  /** The data folder's "Sources". */
  folder: string;
  /** As `SourcesOptions.addFile`. */
  addFile(
    path: string,
    folderId: string | null,
    added: (documentId: string) => void,
  ): Promise<Document | null>;
  document(id: string): Document;
}

/** The name the file has at its address: "outlook-2026" of ".../reports/outlook-2026.pdf". */
function nameAt(address: string): string {
  const url = URL.parse(address);
  const last = url?.pathname.split("/").filter(Boolean).at(-1) ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // Not UTF-8 underneath: the name as the address has it.
  }
  return name.replace(/\.pdf$/i, "").trim() || (url?.host ?? address);
}

export function createAddressPdfs({ db, now, folder, addFile, document }: AddressPdfsOptions) {
  return {
    /** The Document whose file came from `address`, whether by its address or by Find sources. */
    at(address: string): Document | null {
      const id = documentFoundAt(db, address);
      return id === null ? null : document(id);
    },

    async keep(pdf: FetchedPdf, address: string, folderId: string | null): Promise<Document> {
      const path = await writeSourceFile(folder, nameAt(address), ".pdf", pdf.pdf);
      let recorded = false;
      const record = (documentId: string) => {
        recorded = true;
        const at = now();
        recordFoundSource(
          db,
          {
            documentId,
            recordId: null,
            provider: { id: "web", name: URL.parse(address)?.host ?? address },
            workKey: `url:${address}`,
            address,
            licence: null,
            version: null,
            versionDate: null,
            fetchedAt: at,
          },
          at,
        );
      };
      const added = await addSourceFile(path, (stored) =>
        addFile(path, folderId, (id) => {
          stored();
          record(id);
        }),
      );
      if (!added) {
        throw new WebPageError("not-a-page", "The PDF at the address couldn't be added.");
      }
      if (!recorded) record(added.id);
      return added;
    },
  };
}
