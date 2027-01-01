/** Whether what is there after a stop is what the User had been told was kept (#5195). */
import type { Step } from "./plan";
import type { View } from "./view";

type Json = unknown;
const isGroup = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const shown = (value: Json) => {
  const text = value === undefined ? "nothing" : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};

/** Where two views differ, one line each. */
export function differences(there: Json, expected: Json, at = ""): string[] {
  if (JSON.stringify(there) === JSON.stringify(expected)) return [];
  if (isGroup(there) && isGroup(expected)) {
    return [...new Set([...Object.keys(there), ...Object.keys(expected)])].flatMap((key) =>
      differences(there[key], expected[key], at === "" ? key : `${at} › ${key}`),
    );
  }
  return [`${at}: ${shown(there)}, not ${shown(expected)}`];
}

const UNDER_WAY = new Set(["recording", "paused"]);

/**
 * What a call was heard to say comes at its own pace, so its lines are counted, and looked through
 * for doubles, apart. `stopped`: the view as a stop leaves it, where a call that recorded waits for
 * the User.
 */
function opened(view: View, stopped: boolean): View {
  const calls = Object.entries(view.calls).map(([name, call]) => [
    name,
    stopped && call.status === "recording"
      ? { status: "paused", pausedBy: "interrupted", lines: 0 }
      : { ...call, lines: 0 },
  ]);
  const underWay = (name: string) => UNDER_WAY.has(view.calls[name]?.status ?? "");
  // A call's Transcript is made with the first words heard.
  const documents = Object.entries(view.documents).flatMap(([name, each]) => {
    const [, call] = name.match(/^Transcript · (.*)/) ?? [];
    if (call === undefined) return [[name, each]];
    return underWay(call) ? [] : [[name, { ...each, text: "" }]];
  });
  return {
    ...view,
    notes: Object.fromEntries(
      Object.entries(view.notes).map(([name, { unreadByMark: _unread, ...note }]) => [name, note]),
    ),
    calls: Object.fromEntries(calls),
    documents: Object.fromEntries(documents),
    // A folder's files wait too while a call records, and are read once a stop ended it.
    linked: Object.keys(view.calls).some(underWay)
      ? view.linked.map((each) => each.replace(/ \d+\/(\d+)$/, " $1"))
      : view.linked,
  };
}

/**
 * Both views without what was read of the files that waited in one of them: a file waits while a
 * call records, and is read once a stop ended the call.
 */
function unread(there: View, expected: View): [View, View] {
  const waiting = [there, expected].flatMap((view) =>
    Object.entries(view.documents).filter(([, each]) => each.status === "queued"),
  );
  const drop = (view: View): View => ({
    ...view,
    documents: {
      ...view.documents,
      ...Object.fromEntries(
        waiting.flatMap(([name]) => {
          const document = view.documents[name];
          if (!document) return [];
          const read = document.status === "ready" || document.status === "queued";
          return [[name, { ...document, status: read ? "queued" : document.status, text: "" }]];
        }),
      ),
    },
  });
  return [drop(there), drop(expected)];
}

/** What a step may leave half done without the User losing or doubling anything, taken out of both. */
function without(view: View, step: Step | undefined, before: View): View {
  switch (step?.do) {
    case "addFiles": {
      const added = new Set(step.files.map((each) => each.name));
      const documents = Object.entries(view.documents).filter(([name]) => !added.has(name));
      return { ...view, documents: Object.fromEntries(documents) };
    }
    // A Markdown file and the pictures it links are written one by one, and then said to be saved.
    case "export":
    case "exportAgain": {
      const output = Object.entries(view.output).filter(
        ([name]) => name in before.output || !/picture-\w+\.png$/.test(name),
      );
      return { ...view, output: Object.fromEntries(output) };
    }
    // A call not begun yet is a Note ready to record, and takes its title after.
    case "startCall": {
      const begun = Object.keys(view.calls).filter((name) => view.calls[name]?.status === "ready");
      const drop = <T>(all: Record<string, T>) =>
        Object.fromEntries(Object.entries(all).filter(([name]) => !begun.includes(name)));
      return { ...view, notes: drop(view.notes), calls: drop(view.calls) };
    }
    // Whether its request was answered or stopped, the Note reads as before or as asked.
    case "ask":
    case "askToChange":
    case "askForDeckChange": {
      const words =
        step.do === "ask" ? step.words : step.do === "askToChange" ? step.line : step.text;
      const deck = step.do === "askForDeckChange" ? view.decks[step.deck] : undefined;
      const prior = step.do === "askForDeckChange" ? before.decks[step.deck]?.suggestions : [];
      return {
        ...view,
        requests: view.requests.filter((each) => !each.includes(`${words} →`)),
        ...(deck && step.do === "askForDeckChange"
          ? {
              decks: {
                ...view.decks,
                [step.deck]: {
                  ...deck,
                  suggestions: deck.suggestions.filter((suggestion) => prior?.includes(suggestion)),
                },
              },
            }
          : {}),
      };
    }
    // Which state the deck was put back to last is written down once its file is whole.
    case "editDeck":
    case "answerDeckChange":
    case "putDeckBack": {
      const deck = view.decks[step.deck];
      if (!deck) return view;
      return {
        ...view,
        decks: {
          ...view.decks,
          [step.deck]: {
            ...deck,
            before: null,
            ...(step.do === "answerDeckChange"
              ? {
                  suggestions: deck.suggestions.filter(
                    (suggestion) => suggestion !== before.decks[step.deck]?.suggestions[0],
                  ),
                }
              : {}),
          },
        },
      };
    }
    default:
      return view;
  }
}

const EVIDENCE_UNKEPT = "not-checked (evidence-unkept): ";

/** A check gives its marks in turns, and those given stay: none may be lost, or neither old nor new. */
function partlyChecked(there: View, before: View, after: View | undefined, step?: Step): View {
  if (step?.do !== "checkNote") return there;
  const note = there.notes[step.note];
  const had = before.notes[step.note]?.marks;
  if (!note || !had) return there;
  const known = new Set([...had, ...(after?.notes[step.note]?.marks ?? [])]);
  const sentence = (mark: string) => mark.slice(mark.indexOf(": "));
  const marked = note.marks.map(sentence);
  const kept = had.every((each) => {
    const at = marked.indexOf(sentence(each));
    if (at >= 0) marked.splice(at, 1);
    return at >= 0;
  });
  // A Not found can differ when its saved unread list names the source the finished run found.
  const isKnown = (mark: string, index: number) => {
    if (known.has(mark) || mark.startsWith(EVIDENCE_UNKEPT)) return true;
    const prefix = "unsupported: ";
    if (!mark.startsWith(prefix)) return false;
    const text = mark.slice(prefix.length);
    if (!after?.notes[step.note]?.marks.includes(`supported: ${text}`)) return false;
    return (note.unreadByMark?.[index] ?? []).some((name) =>
      after?.documents[name]?.text.includes(text),
    );
  };
  if (!kept || !note.marks.every(isKnown)) return there;
  return { ...there, notes: { ...there.notes, [step.note]: { ...note, marks: had } } };
}

/**
 * After a finished `checkNote`, a sentence may stand as `not-checked` only when its reason is
 * `evidence-unkept`, and only as many of them as `agents.ownCheck` said in `unkept`.
 */
function withUnkeptEvidence(
  there: View,
  expected: View,
  unkept?: Readonly<Record<string, number>>,
): View {
  if (!unkept || Object.keys(unkept).length === 0) return there;
  const sentenceOf = (mark: string) => {
    const at = mark.indexOf(": ");
    return at < 0 ? null : mark.slice(at + 2);
  };
  let changed = false;
  const notes = { ...there.notes };
  for (const [name, allowed] of Object.entries(unkept)) {
    if (allowed <= 0) continue;
    const actual = there.notes[name];
    const want = expected.notes[name];
    if (!actual || !want || actual.marks.length !== want.marks.length) continue;
    let used = 0;
    const marks = actual.marks.map((mark, index) => {
      const target = want.marks[index] as string;
      if (mark === target) return mark;
      if (
        mark.startsWith(EVIDENCE_UNKEPT) &&
        mark.slice(EVIDENCE_UNKEPT.length) === sentenceOf(target)
      ) {
        used += 1;
        return target;
      }
      return mark;
    });
    if (used > 0 && used <= allowed) {
      notes[name] = { ...actual, marks };
      changed = true;
    }
  }
  return changed ? { ...there, notes } : there;
}

/** What says it is at work though nothing worked on it since the last start. */
const saysAtWork = (there: View): string[] => [
  ...there.requests.filter((each) => each.includes(" → working")),
  ...Object.entries(there.calls)
    .filter(([, call]) => call.status === "recording")
    .map(([name]) => `${name} → recording`),
];

/**
 * How what is there differs from both what the User had before the step under way and what it would
 * have made; empty when it is one of them.
 */
export function notKept(
  there: View,
  before: View,
  after: View | undefined,
  step?: Step,
  unkept?: Readonly<Record<string, number>>,
): string[] {
  const working = saysAtWork(there);
  if (working.length > 0) return working.map((each) => `at work: ${each}`);
  const now = opened(partlyChecked(there, before, after, step), false);
  const candidates = [before, ...(after ? [after] : [])].map((view) =>
    differences(
      ...unread(
        without(withUnkeptEvidence(now, view, unkept), step, before),
        without(opened(view, true), step, before),
      ),
    ),
  );
  return candidates.reduce((least, each) => (each.length < least.length ? each : least));
}
