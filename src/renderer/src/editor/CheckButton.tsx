import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CheckMarkIcon, ClaimMarkIcon, NotYetCitedIcon, StopLineIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";
import type { NoteStateMark } from "../noteState";
import { type CheckButtonView, nextHeldWidth } from "./checkButtonState";

/** The state's mark, as the margin draws the worst thing it found. */
function StateMark({ mark }: { mark: NoteStateMark }) {
  switch (mark) {
    case "checked":
      return <CheckMarkIcon check="found" className="note-check-mark" />;
    case "contradicted":
      return <ClaimMarkIcon state="contradicted" className="note-check-mark" />;
    case "unsupported":
      return <ClaimMarkIcon state="unsupported" className="note-check-mark" />;
    case "notFound":
      return <CheckMarkIcon check="not-found" className="note-check-mark" />;
    case "recheck":
      return <ClaimMarkIcon state="needs-recheck" className="note-check-mark" />;
    case "notChecked":
      return <ClaimMarkIcon state="not-checked" className="note-check-mark" />;
    case "notYetCited":
      return <NotYetCitedIcon className="note-check-mark note-check-mark--wide" />;
  }
}

function Mark({ mark }: { mark: CheckButtonView["mark"] }) {
  if (mark === "check") {
    return (
      <ClaimMarkIcon
        state="not-checked"
        className="note-check-mark note-check-mark--compact-only"
      />
    );
  }
  if (mark === "running") return <span aria-hidden="true" className="note-check-dot" />;
  return <StateMark mark={mark} />;
}

/**
 * The widest the Check and its Stop have been since a run began, while it is `held`: a run's words
 * changing, its Stop going and the result it ends in move nothing beside them until the User types
 * (#2519).
 */
function useHeldWidth(
  room: RefObject<HTMLElement | null>,
  held: boolean,
  measureKey: string,
  structuralKey: string,
  running: boolean,
): number | null {
  const [width, setWidth] = useState<number | null>(null);
  const widthRef = useRef<number | null>(null);
  const lastKey = useRef<string | null>(null);
  const lastStructural = useRef<string | null>(null);
  useEffect(() => {
    const element = room.current;
    if (!held || !running || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1];
      const measured =
        box?.borderBoxSize?.[0]?.inlineSize ??
        box?.contentRect.width ??
        element.getBoundingClientRect().width;
      const next = nextHeldWidth(widthRef.current, measured);
      if (next !== widthRef.current) {
        widthRef.current = next;
        setWidth(next);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [room, held, running]);
  useLayoutEffect(() => {
    if (!held) {
      lastKey.current = null;
      lastStructural.current = null;
      widthRef.current = null;
      setWidth((prev) => (prev === null ? prev : null));
      return;
    }
    if (lastKey.current === measureKey) return;
    lastKey.current = measureKey;
    // While a check runs and a width is already held, progress ticks only grow or hold steady:
    // ResizeObserver picks up any wider digit count after paint instead of forcing synchronous
    // full-document layout on every checked sentence.
    if (
      running &&
      widthRef.current !== null &&
      lastStructural.current === structuralKey &&
      typeof ResizeObserver !== "undefined"
    ) {
      return;
    }
    lastStructural.current = structuralKey;
    const measured = room.current?.getBoundingClientRect().width ?? 0;
    const next = nextHeldWidth(widthRef.current, measured);
    widthRef.current = next;
    setWidth((prev) => (next === prev ? prev : next));
  }, [room, held, measureKey, structuralKey, running]);
  return width;
}

/** A run's end draws its words in a few steps; the last of them is what is said. */
const SAID_AFTER_MS = 500;

/** What a run ended in, once, for a screen reader: the button's own words change in silence. */
function CheckEnded({ view }: { view: CheckButtonView }) {
  const language = useLanguage();
  const running = view.kind === "checking";
  const { words, title } = view;
  const result = title.startsWith(words) ? title : `${words} · ${title}`;
  const waiting = useRef(false);
  const lastLanguage = useRef(language);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (lastLanguage.current === language) return;
    lastLanguage.current = language;
    setSaid("");
  }, [language]);
  useEffect(() => {
    if (running) {
      waiting.current = true;
      setSaid("");
    }
    if (running || !waiting.current) return;
    const timer = window.setTimeout(() => {
      waiting.current = false;
      setSaid(result);
    }, SAID_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [running, result]);
  return (
    <span role="status" data-testid="note-check-said" className="sr-only">
      {said}
    </span>
  );
}

/** True after `running` ends until `key` changes or a new run begins, to keep the pill's width. */
export function useJustCheckedRun(key: string, running: boolean): boolean {
  const [state, setState] = useState({ key, running, ended: false });
  if (state.key !== key) setState({ key, running, ended: false });
  else if (state.running !== running) setState({ key, running, ended: !running });
  return state.ended;
}

/**
 * The Note's Check (#3794): the word Check and the sentences not checked yet, dark while they
 * wait, which checks in one press; while it runs, how far it has got, with Stop; then what the
 * check found, which opens the Checks card. Carries the room its running words and Stop will take,
 * drawn by nothing, for the row's fit to count before a run begins (#3765).
 */
export function CheckButton({
  of,
  view,
  open,
  onPress,
  onStop,
  place,
  pill,
}: {
  /** What it checks, where one button goes on to another file: only its own run's end is said. */
  of?: string;
  view: CheckButtonView;
  open: boolean;
  onPress(from: HTMLElement): void;
  onStop: (() => void) | null;
  place: "strip" | "line";
  /** The pill itself, for a card opened without a press on it. */
  pill?: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  const room = useRef<HTMLSpanElement>(null);
  const ghost = useRef<HTMLSpanElement>(null);
  const structuralKey = `${view.kind}\0${view.mark}\0${view.count ?? ""}\0${view.short ?? ""}\0${onStop !== null ? 1 : 0}\0${place}`;
  const heldKey = `${structuralKey}\0${view.words}`;
  const held = useHeldWidth(room, view.fresh, heldKey, structuralKey, view.kind === "checking");
  useLayoutEffect(() => {
    const element = room.current;
    const sample = ghost.current;
    if (place !== "strip" || !element || !sample || !element.closest(".viewer-header")) return;
    const measure = () => {
      const width = Math.ceil(sample.getBoundingClientRect().width);
      if (width > 0) element.style.setProperty("--note-check-reserve", `${width}px`);
      else element.style.removeProperty("--note-check-reserve");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(sample);
    return () => {
      observer.disconnect();
      element.style.removeProperty("--note-check-reserve");
    };
  }, [place]);
  const opensCard = view.kind !== "check" && view.kind !== "unavailable" && !view.disabled;
  return (
    <span
      ref={room}
      className="note-check"
      data-testid={place === "strip" ? "note-check-place" : "note-check-line"}
      data-place={place}
      data-running={view.kind === "checking" ? "" : undefined}
      data-held={held === null ? undefined : ""}
      style={held === null ? undefined : ({ "--note-check-held": `${held}px` } as CSSProperties)}
    >
      <button
        ref={pill}
        type="button"
        data-testid="note-check"
        data-state={view.kind}
        data-tone={view.tone}
        data-outdated={view.outdated ? "" : undefined}
        disabled={view.disabled}
        title={view.title === "" ? undefined : view.title}
        aria-haspopup={opensCard ? "dialog" : undefined}
        aria-expanded={opensCard ? open : undefined}
        className="note-check-button"
        onClick={(event) => onPress(event.currentTarget)}
      >
        <Mark mark={view.mark} />
        <span className="note-check-words">{view.words}</span>
        {view.count !== null && <span className="note-check-count">{view.count}</span>}
        {view.short !== null && (
          <span aria-hidden="true" className="note-check-short">
            {view.short}
          </span>
        )}
      </button>
      <CheckEnded key={of} view={view} />
      {onStop && (
        <button
          type="button"
          data-testid="note-check-stop"
          aria-label={t("checks.stop")}
          title={t("checks.stop")}
          className="note-check-stop"
          onClick={onStop}
        >
          <StopLineIcon />
        </button>
      )}
      {place === "strip" && (
        <span ref={ghost} aria-hidden="true" className="note-check-ghost">
          <span className="note-check-button">
            <span className="note-check-dot" />
            <span className="note-check-words" data-words={view.widest} />
          </span>
          <span className="note-check-stop" />
        </span>
      )}
    </span>
  );
}
