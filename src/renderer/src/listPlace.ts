import type { OpenWhere } from "../../core/api";
import { currentTabOf } from "./layoutSlice";
import { type AppState, exampleMindIds } from "./store";

/**
 * Where a Document from a list opens: beside a Note, but over the example, which is there to be
 * looked at and left, so the User's first file has the whole window. One opened at a place in it
 * (`placed`) is a source, shown beside the example too.
 */
export function listPlace(
  state: Pick<AppState, "layout" | "examples" | "otherExamples">,
  placed: boolean,
): OpenWhere {
  const shown = currentTabOf(state.layout)?.item;
  const overExample =
    !placed && shown?.kind === "mind" && exampleMindIds(state).includes(shown.mindId);
  return { in: overExample ? "place" : "beside" };
}
