import { autoUpdate } from "@floating-ui/dom";
import { type Editor, useEditorState } from "@tiptap/react";
import { type KeyboardEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFindHandle } from "../commands/handles";
import { ChevronDownLineIcon, ChevronUpLineIcon, CloseLineIcon } from "../components/icons";
import { ProblemMark } from "../components/ProblemLine";
import { useTabPlace } from "../components/tabs/tabItems";
import { useT } from "../i18n";
import { useMindTools } from "../mindTools";
import { asOneStep } from "./editorUndo";
import { computeFindBarCorner, type FindBarCorner } from "./findBarLayout";
import {
  clearFind,
  closeFind,
  findStateOf,
  replaceAllInMind,
  replaceCurrentInMind,
  setFindQuery,
  stepFind,
} from "./findInMind";
import { visibleTextBetween } from "./proposalRewrites";

/** The words selected in one line, to start the search with. */
function selectedWords(editor: Editor): string {
  const { from, to, empty, $from } = editor.state.selection;
  if (empty || !$from.sameParent(editor.state.selection.$to)) return "";
  const text = visibleTextBetween(editor.state, from, to);
  return text.length <= 100 ? text : "";
}

/**
 * Where the bar sits: the top right of what shows of the Mind, followed as that moves too. Opening
 * a file beside it slides the sidebar away, and its size is the same before and after (#5175).
 */
function useCorner(editor: Editor, bar: RefObject<HTMLElement | null>) {
  const [corner, setCorner] = useState<FindBarCorner | null>(null);
  useEffect(() => {
    const scroller = editor.view.dom.closest(".mind-scroller");
    if (!scroller || !bar.current) return;
    const measure = () => {
      const box = scroller.getBoundingClientRect();
      setCorner(computeFindBarCorner(box, window.innerWidth));
    };
    const stopAuto = autoUpdate(scroller, bar.current, measure);
    const shell = scroller.closest(".workbench") ?? document.body;
    shell.addEventListener("transitionend", measure);
    window.addEventListener("resize", measure);
    return () => {
      stopAuto();
      shell.removeEventListener("transitionend", measure);
      window.removeEventListener("resize", measure);
    };
  }, [editor, bar]);
  return corner ?? undefined;
}

/**
 * Find and replace in the Mind (⌘F, ⌥⌘F): a field, how many matches there are
 * and which is current; next and previous; and Replace, with the options Word
 * has, Match case and Whole word. Replace and Replace all are one step of the
 * note's Undo, and the line says how many were replaced ("Replaced 14 ·
 * Undo"). Enter goes on, Shift+Enter goes back, Esc closes it and puts the
 * cursor on the current match. The matches are marked in the text
 * (`findInMind`), and counted again as the text changes.
 */
export function FindBar({ editor, onClose }: { editor: Editor; onClose(): void }) {
  const t = useT();
  const bar = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => selectedWords(editor));
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [replaced, setReplaced] = useState<number | null>(null);
  const replacing = useRef(false);
  const readOnly = !editor.isEditable;
  const cjk = useMemo(() => /\p{Script=Han}/u.test(query), [query]);
  const wholeWordOn = wholeWord && !cjk;
  const corner = useCorner(editor, bar);
  const requests = useMindTools((state) => state.findRequests);
  const withReplace = useMindTools((state) => state.findReplace);
  const { count, current } = useEditorState({
    editor,
    selector: ({ editor: now }) => {
      const state = findStateOf(now);
      return { count: state.matches.length, current: state.current };
    },
  });

  // Each ⌘F puts the cursor in the field, with what is in it selected.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `requests` is what asks for it.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
    // The editor takes the focus back a frame after Esc closes the outline or a menu. Take it back
    // only when it has left the bar: by then the User may already be in the Replace field.
    const frame = requestAnimationFrame(() => {
      if (!bar.current?.contains(document.activeElement)) field.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [requests]);

  // Also when the editor is made again (the Mind's document changed), which starts without marks,
  // and when the Replace row opens or closes (Replace matches as typed, Find alone folds).
  useEffect(() => {
    if (!editor.isDestroyed) {
      setFindQuery(editor, query, {
        matchCase,
        wholeWord: wholeWordOn,
        exact: withReplace,
        skipDeletes: withReplace,
      });
    }
  }, [editor, query, matchCase, wholeWordOn, withReplace]);

  useEffect(
    () => () => {
      if (!editor.isDestroyed) clearFind(editor);
    },
    [editor],
  );

  // Typing in the note after a replacement means its Undo no longer takes back only that.
  useEffect(() => {
    const changed = () => {
      if (!replacing.current) setReplaced(null);
    };
    editor.on("update", changed);
    return () => {
      editor.off("update", changed);
    };
  }, [editor]);

  const place = useTabPlace();
  const handle = useMemo(
    () => ({
      next: () => stepFind(editor, 1),
      previous: () => stepFind(editor, -1),
      contains: (element: Element | null) =>
        element !== null && (bar.current?.contains(element) ?? false),
    }),
    [editor],
  );
  useFindHandle(place?.tabId, handle);

  const close = () => {
    closeFind(editor);
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (event.key === "Enter") {
      event.preventDefault();
      stepFind(editor, event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  const onReplaceKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (event.key === "Enter") {
      event.preventDefault();
      replaceOne();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  const undoReplace = () => {
    editor.commands.undo();
    setReplaced(null);
    field.current?.focus();
  };

  // Esc closes the bar from any of its controls, not only its fields.
  const onBarKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && replaced !== null) {
      event.preventDefault();
      event.stopPropagation();
      editor.commands.undo();
      setReplaced(null);
      field.current?.focus();
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  const asReplace = <T,>(replace: () => T): T => {
    replacing.current = true;
    try {
      return asOneStep(editor, replace);
    } finally {
      replacing.current = false;
    }
  };

  function replaceOne() {
    if (readOnly || query === "" || count === 0) return;
    const done = asReplace(() =>
      replaceCurrentInMind(editor, query, replacement, {
        matchCase,
        wholeWord: wholeWordOn,
        exact: true,
      }),
    );
    if (done !== null && done > 0) {
      setReplaced(done);
      field.current?.focus();
    }
  }

  function replaceAll() {
    if (readOnly || query === "") return;
    const done = asReplace(() =>
      replaceAllInMind(editor, query, replacement, {
        matchCase,
        wholeWord: wholeWordOn,
        exact: true,
      }),
    );
    if (done > 0) {
      setReplaced(done);
      field.current?.focus();
    }
  }

  const status =
    query === ""
      ? ""
      : count === 0
        ? t("editor.find.none")
        : t("editor.find.count", { current: current + 1, total: count });

  return createPortal(
    <search
      ref={bar}
      data-testid="find-bar"
      aria-label={t(withReplace ? "editor.replace.label" : "editor.find.label")}
      style={corner}
      className="find-bar"
      onKeyDown={onBarKeyDown}
    >
      <div className="find-row">
        <input
          ref={field}
          type="text"
          data-testid="find-field"
          aria-label={t("editor.find.label")}
          placeholder={t("editor.find.placeholder")}
          value={query}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setReplaced(null);
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          data-testid="find-match-case"
          title={t("editor.find.matchCase")}
          aria-label={t("editor.find.matchCase")}
          aria-pressed={matchCase}
          className={`find-option ${matchCase ? "find-option--on" : ""}`}
          onClick={() => {
            setMatchCase((on) => !on);
            setReplaced(null);
          }}
        >
          Aa
        </button>
        <button
          type="button"
          data-testid="find-whole-word"
          title={t(cjk ? "editor.find.wholeWord.cjk" : "editor.find.wholeWord")}
          aria-label={t(cjk ? "editor.find.wholeWord.cjk" : "editor.find.wholeWord")}
          aria-pressed={wholeWordOn}
          disabled={cjk}
          className={`find-option ${wholeWordOn ? "find-option--on" : ""}`}
          onClick={() => {
            setWholeWord((on) => !on);
            setReplaced(null);
          }}
        >
          ab
        </button>
        <span
          data-testid="find-count"
          aria-live="polite"
          className={`find-count ${count === 0 && query !== "" ? "find-count--none" : ""}`}
        >
          {count === 0 && query !== "" && <ProblemMark />}
          {status}
        </span>
        <button
          type="button"
          data-testid="find-previous"
          title={t("editor.find.previous")}
          aria-label={t("editor.find.previous")}
          disabled={count === 0}
          onClick={handle.previous}
        >
          <ChevronUpLineIcon />
        </button>
        <button
          type="button"
          data-testid="find-next"
          title={t("editor.find.next")}
          aria-label={t("editor.find.next")}
          disabled={count === 0}
          onClick={handle.next}
        >
          <ChevronDownLineIcon />
        </button>
        <button
          type="button"
          data-testid="find-close"
          title={t("editor.find.close")}
          aria-label={t("editor.find.close")}
          onClick={close}
        >
          <CloseLineIcon />
        </button>
      </div>
      {withReplace && (
        <div className="find-row find-row--replace">
          <input
            type="text"
            data-testid="replace-field"
            aria-label={t("editor.replace.placeholder")}
            placeholder={t("editor.replace.placeholder")}
            value={replacement}
            spellCheck={false}
            onChange={(event) => {
              setReplacement(event.target.value);
              setReplaced(null);
            }}
            onKeyDown={onReplaceKeyDown}
          />
          <button
            type="button"
            data-testid="replace-one"
            className="find-action"
            disabled={count === 0 || readOnly}
            title={readOnly ? t("mind.readOnly.body") : undefined}
            onClick={replaceOne}
          >
            {t("editor.replace.one")}
          </button>
          <button
            type="button"
            data-testid="replace-all"
            className="find-action"
            disabled={count === 0 || readOnly}
            title={readOnly ? t("mind.readOnly.body") : undefined}
            onClick={replaceAll}
          >
            {t("editor.replace.all")}
          </button>
        </div>
      )}
      {withReplace && readOnly && (
        <p data-testid="find-read-only" className="find-read-only">
          {t("mind.readOnly.body")}
        </p>
      )}
      {replaced !== null && (
        <button
          type="button"
          data-testid="find-replaced"
          className="find-replaced"
          onClick={undoReplace}
        >
          {t("editor.find.replaced", { count: replaced })}
        </button>
      )}
    </search>,
    document.body,
  );
}
