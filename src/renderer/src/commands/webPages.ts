import { writeClipboardText } from "../clipboard";
import { files } from "../core";
import { useAppStore } from "../store";
import { useWebPages } from "../webPages";
import { citationHandle } from "./handles";
import type { Command, CommandContext } from "./registry";
import { documentsOf, everyDocument } from "./targets";

const webPagesOf = (ctx: CommandContext) => documentsOf(ctx).filter((document) => document.web);

/** Only while every Document it acts on is a web page. */
const onWebPages = (ctx: CommandContext) => everyDocument(ctx, (document) => !!document.web);

const reportError = (error: unknown) => useAppStore.getState().reportError(error);

export const webPageCommands: readonly Command[] = [
  {
    id: "webPage.add",
    label: "sidebar.plus.addWebPage",
    group: "main",
    reversible: true,
    run: () => useWebPages.getState().openDialog(),
  },
  {
    id: "document.fetchAgain",
    label: "webPages.fetchAgain",
    group: "main",
    appliesTo: ["document"],
    when: onWebPages,
    // Older versions stay for the Citations that quote them (ADR-0010).
    reversible: true,
    run: async (ctx) => {
      await Promise.all(webPagesOf(ctx).map((each) => useWebPages.getState().fetchAgain(each)));
    },
  },
  {
    id: "document.openLivePage",
    label: "webPages.openLive",
    group: "file",
    when: (ctx) =>
      onWebPages(ctx) ||
      !!ctx.here?.["document.openLivePage"] ||
      (ctx.surface === "palette" && !!citationHandle.current?.here()?.["document.openLivePage"]),
    reversible: true,
    run: (ctx) => {
      const citation =
        ctx.here?.["document.openLivePage"] ??
        (ctx.surface === "palette"
          ? citationHandle.current?.here()?.["document.openLivePage"]
          : undefined);
      if (!onWebPages(ctx) && citation) {
        citation();
      } else {
        for (const each of webPagesOf(ctx))
          files.openDocumentExternally(each.id).catch(reportError);
      }
    },
  },
  {
    id: "document.copyAddress",
    label: "webPages.copyAddress",
    group: "file",
    appliesTo: ["document"],
    when: onWebPages,
    reversible: true,
    run: (ctx) => {
      const addresses = webPagesOf(ctx).flatMap((each) => (each.web ? [each.web.address] : []));
      writeClipboardText(addresses.join("\n")).catch(reportError);
    },
  },
];
