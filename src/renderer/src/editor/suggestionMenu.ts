import { shift, size } from "@floating-ui/dom";

const edge = 8;

export const suggestionMenu = {
  strategy: "fixed" as const,
  middleware: [
    shift({ padding: edge }),
    size({
      padding: edge,
      apply({ availableHeight, elements }) {
        const { floating } = elements;
        const room = Math.max(0, Math.floor(availableHeight));
        const previous = Number.parseInt(floating.style.getPropertyValue("--suggestion-room"), 10);
        floating.style.setProperty("--suggestion-room", `${room}px`);
        if (room < previous) {
          floating.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
        }
      },
    }),
  ],
};
