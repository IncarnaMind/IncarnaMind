import { Extension } from "@tiptap/core";
import { MAIL_QUOTE_ATTRIBUTE } from "../../../shared/mailThread";

/** How a block quote says in HTML that a mail program made it. */
export const MAIL_QUOTE_HTML = "data-mail-quote";

export const MailQuoteAttribute = Extension.create({
  name: "mailQuoteAttribute",

  addGlobalAttributes() {
    return [
      {
        types: ["blockquote"],
        attributes: {
          [MAIL_QUOTE_ATTRIBUTE]: {
            default: null,
            parseHTML: (element: HTMLElement) => element.hasAttribute(MAIL_QUOTE_HTML) || null,
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes[MAIL_QUOTE_ATTRIBUTE] ? { [MAIL_QUOTE_HTML]: "" } : {},
          },
        },
      },
    ];
  },
});
