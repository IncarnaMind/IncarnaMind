import { getSchema, getTextBetween, getTextSerializersFromSchema } from "@tiptap/core";
import { expect, test } from "vitest";
import { withListText } from "../../src/renderer/src/editor/listText";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const schema = getSchema(noteExtensions());

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const list = (type: string, items: unknown[][], attrs?: object) => ({
  type,
  attrs,
  content: items.map((content) => ({
    type: type === "taskList" ? "taskItem" : "listItem",
    content,
  })),
});

function plainText(...content: unknown[]): string {
  const copied = schema.nodeFromJSON({ type: "doc", content });
  return getTextBetween(
    copied,
    { from: 0, to: copied.content.size },
    { textSerializers: withListText(copied, getTextSerializersFromSchema(schema)) },
  );
}

test("a list in a plain-text mail is a line for each item", () => {
  expect(
    plainText(
      p("Three things to know:"),
      list("bulletList", [
        [
          p("218,600 passengers"),
          list("bulletList", [[p("Weekdays: 640")], [p("周末：410 人次")]]),
        ],
        [p("341 days in service")],
      ]),
      p("Best regards,"),
    ),
  ).toBe(
    "Three things to know:\n\n- 218,600 passengers\n  - Weekdays: 640\n  - 周末：410 人次\n- 341 days in service\n\nBest regards,",
  );
});

test("a numbered list keeps the numbers the page shows", () => {
  expect(
    plainText(list("orderedList", [[p("Ferry")], [p("Bus"), p("From May.")]], { start: 3 })),
  ).toBe("3. Ferry\n4. Bus\n   From May.");
});

test("to-dos keep their ticks", () => {
  expect(
    plainText({
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { checked: true }, content: [p("Ask Lena")] },
        { type: "taskItem", attrs: { checked: false }, content: [p("Book the room")] },
      ],
    }),
  ).toBe("[x] Ask Lena\n[ ] Book the room");
});

test("words copied out of one item have no bullet", () => {
  const copied = plainText(list("bulletList", [[p("218,600 passengers")]]));
  expect(copied.trim()).toBe("218,600 passengers");
});
