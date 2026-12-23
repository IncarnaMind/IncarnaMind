import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { MessageKey } from "../../../../shared/i18n";
import { useGap, useT } from "../../i18n";
import { CheckLineIcon, ChevronLeftLineIcon } from "../icons";
import { OnThisComputer } from "../OnThisComputer";

export type SetupStep = "work" | "ai" | "meetings";

const STEP_NAMES: Record<SetupStep, MessageKey> = {
  work: "setupPage.progress.work",
  ai: "setupPage.progress.ai",
  meetings: "setupPage.progress.meetings",
};

/** Whether the User last pressed a key rather than the pointer on this window, for a new step. */
const keyboardLastByWindow = new WeakMap<Window, boolean>();
function isKeyboardLast(): boolean {
  return typeof window !== "undefined" && (keyboardLastByWindow.get(window) ?? false);
}
function trackModality(): boolean {
  if (typeof window === "undefined") return false;
  if (!keyboardLastByWindow.has(window)) {
    keyboardLastByWindow.set(window, false);
    const target = window;
    target.addEventListener("pointerdown", () => keyboardLastByWindow.set(target, false), true);
    target.addEventListener("keydown", () => keyboardLastByWindow.set(target, true), true);
  }
  return keyboardLastByWindow.get(window) ?? false;
}
trackModality();

export const setupLinkClass =
  "rounded-sm text-accent-strong underline-offset-2 hover:underline focus-visible:outline-offset-0";

/** Where a step is in the setup, and how it moves on. */
export interface StepPlace {
  steps: readonly SetupStep[];
  at: number;
  /** Completed step summaries shown beside their step names on later steps (e.g. connected AI). */
  done?: Partial<Record<SetupStep, string>>;
  next(): void;
  /** Absent on the first step shown. */
  back?(): void;
}

/**
 * One step of the first run's setup (#3296): the progress line and the title at the panel's top,
 * where they stay from step to step, the step's choices under them, and its foot. `view` names
 * what the panel shows; when it changes, the focus goes to its first choice or field.
 */
export function SetupPanel({
  place,
  view,
  ready = true,
  title,
  lead,
  crumb,
  foot,
  children,
}: {
  place: StepPlace;
  view: string;
  /** False while the view's choices are still loading, so focus lands once they arrive. */
  ready?: boolean;
  title: string;
  lead?: string;
  crumb?: { label: string; onClick(): void };
  foot: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // Suppresses stale :hover on a foot button that landed under a stationary pointer after stepping
  // from the previous step's Skip/Continue button (#3819), until the pointer actually moves.
  const [freshStep, setFreshStep] = useState(false);
  // Suppresses a stray focus ring when a step mounts at launch or from a pointer click (#3893),
  // while keeping DOM focus ready for keyboard input.
  const [quietFocus, setQuietFocus] = useState(() => !isKeyboardLast());
  useEffect(() => {
    if (!quietFocus) return;
    const clear = () => setQuietFocus(false);
    window.addEventListener("keydown", clear, true);
    return () => window.removeEventListener("keydown", clear, true);
  }, [quietFocus]);
  // When the step's body scrolls above the fixed foot, draw a top rule while more sits below (#3362, #4853).
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const sync = () => setStuck(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resized?.observe(el);
    const mutated = typeof MutationObserver === "undefined" ? null : new MutationObserver(sync);
    mutated?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener("scroll", sync);
      resized?.disconnect();
      mutated?.disconnect();
    };
  }, []);
  const focusFirstChoice = useCallback(() => {
    const within = body.current;
    if (!within) return;
    const chosen = within.querySelector<HTMLElement>("input:checked");
    // Else a form that put the focus on its own safe choice keeps it.
    if (!chosen && within.contains(document.activeElement)) return;
    const first =
      chosen ??
      // A search above a list of choices waits: the first choice takes the focus (#3374).
      within.querySelector<HTMLElement>(
        "input:not([type=hidden]):not([data-later-focus] *), select",
      ) ??
      within.querySelector<HTMLElement>("button[data-first-focus]") ??
      within.querySelector<HTMLElement>("button:not([data-testid=setup-crumb])");
    first?.focus({ preventScroll: true });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new step or view resets quiet focus once.
  useEffect(() => {
    setFreshStep(true);
    setQuietFocus(!trackModality());
    if (body.current) body.current.scrollTop = 0;
    if (ready) focusFirstChoice();
  }, [view]);
  // When a view's choices arrive after the panel mounted, focus the first choice unless the User
  // has already moved focus into the panel or its foot (#4316).
  useEffect(() => {
    if (!ready) return;
    if (panel.current?.contains(document.activeElement)) return;
    focusFirstChoice();
  }, [ready, focusFirstChoice]);
  return (
    <section
      ref={panel}
      data-testid="setup-panel"
      data-step={place.steps[place.at]}
      data-quiet-focus={quietFocus || undefined}
      onKeyDownCapture={() => {
        if (quietFocus) setQuietFocus(false);
      }}
      onPointerDownCapture={() => {
        if (quietFocus) setQuietFocus(false);
      }}
      aria-labelledby="setup-title"
      className="relative flex min-h-0 max-h-full w-full max-w-[640px] flex-col overflow-hidden rounded-[12px] bg-sheet shadow-[0_0_0_1px_var(--color-rule)]"
    >
      <div className="flex shrink-0 px-6 pt-5 [@media(max-height:620px)]:pt-4">
        <ol
          aria-label={t("setupPage.progress", { step: place.at + 1, count: place.steps.length })}
          className="grid flex-1 gap-1.5"
          style={{ gridTemplateColumns: `repeat(${place.steps.length}, minmax(0, 1fr))` }}
        >
          {place.steps.map((step, index) => {
            const done = index < place.at ? place.done?.[step] : undefined;
            const label = done ? `${t(STEP_NAMES[step])} · ${done}` : t(STEP_NAMES[step]);
            return (
              <li
                key={step}
                data-testid="setup-progress-step"
                data-step={step}
                aria-current={index === place.at ? "step" : undefined}
                className={`flex min-w-0 flex-col gap-[7px] text-small leading-4 ${
                  index === place.at ? "text-ink" : "text-ink-meta"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-[3px] rounded-full ${index <= place.at ? "bg-ink" : "bg-rule-strong"}`}
                />
                <span className="flex min-w-0 items-center gap-1" title={done ? label : undefined}>
                  {done && (
                    <CheckLineIcon
                      aria-hidden="true"
                      data-testid="setup-progress-done"
                      className="size-3.5 shrink-0 text-ink"
                    />
                  )}
                  <span className="truncate">{label}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <div
        ref={body}
        data-testid="setup-body"
        className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pt-5 pb-4 [@media(max-height:620px)]:gap-2.5 [@media(max-height:620px)]:pt-3.5 [@media(max-height:620px)]:pb-2.5"
      >
        {crumb && (
          <button
            type="button"
            data-testid="setup-crumb"
            onClick={crumb.onClick}
            className="-ml-1 inline-flex items-center gap-1 self-start rounded-md py-0.5 pr-1.5 pl-0.5 text-ui leading-5 text-ink-secondary hover:bg-hover hover:text-ink"
          >
            <ChevronLeftLineIcon aria-hidden="true" />
            {crumb.label}
          </button>
        )}
        <div className="flex flex-col gap-1">
          <h1 id="setup-title" className="text-heading leading-7 font-semibold text-ink">
            {title}
          </h1>
          {lead !== undefined && (
            <p aria-hidden={lead === "" || undefined} className="text-ui text-ink-secondary">
              {lead || "\u00a0"}
            </p>
          )}
        </div>
        {children}
      </div>
      {foot && (
        <div
          data-testid="setup-foot"
          data-stuck={stuck || undefined}
          data-fresh-step={freshStep || undefined}
          onPointerMove={() => {
            if (freshStep) setFreshStep(false);
          }}
          className={`z-10 flex shrink-0 flex-wrap items-center gap-2 rounded-b-[12px] bg-sheet px-6 pt-3.5 pb-5 [@media(max-height:620px)]:pt-2.5 [@media(max-height:620px)]:pb-3.5 ${
            stuck ? "shadow-[0_-1px_0_var(--color-rule)]" : ""
          }`}
        >
          {foot}
        </div>
      )}
    </section>
  );
}

/** One choice of a step: a box to tick (several allowed) or a round one (one of them). */
export function SetupChoice({
  type,
  name,
  checked,
  title,
  line,
  testId,
  value,
  icon,
  onChange,
}: {
  type: "checkbox" | "radio";
  name: string;
  checked: boolean;
  title: string;
  line?: string;
  testId: string;
  value: string;
  /** Drawn at the tile's start, in a chip; the box then sits at its end. */
  icon?: ReactNode;
  onChange(): void;
}) {
  return (
    <label
      data-testid={testId}
      data-value={value}
      className={`flex min-w-0 cursor-pointer rounded-lg shadow-[inset_0_0_0_1px_var(--color-rule-strong)] hover:bg-hover has-[input:checked]:shadow-[inset_0_0_0_2px_var(--color-ink)] ${
        icon
          ? "items-center gap-3 px-3.5 py-4 has-checked:bg-frame [@media(max-height:620px)]:py-3"
          : "items-start gap-2.5 px-3 py-[11px] [@media(max-height:620px)]:py-2"
      }`}
    >
      <input
        type={type}
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className={`size-4 shrink-0 accent-ink ${icon ? "order-last" : "mt-0.5"}`}
      />
      {icon && (
        <span
          aria-hidden="true"
          className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg ${checked ? "bg-ink text-on-primary" : "bg-chip text-ink-secondary"}`}
        >
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-ui text-ink">{title}</span>
        {line && (
          <span
            className={`text-ink-secondary ${icon ? "mt-0.5 text-small leading-[18px]" : "text-ui leading-5"}`}
          >
            {line}
          </span>
        )}
      </span>
    </label>
  );
}

/** Under every key field of the setup: where keys are kept. */
export function KeysStay() {
  const t = useT();
  return (
    <p data-testid="setup-keys-stay" className="mt-1 text-small leading-[18px]">
      <OnThisComputer>{t("setupPage.keysStay")}</OnThisComputer>
    </p>
  );
}

/** One line in a setup step ending in a "Details" button that unfolds a bordered box under it. */
export function SetupDetails({
  line,
  lineClassName = "text-ui leading-5 text-ink-secondary",
  className = "flex flex-col gap-2",
  lineTestId,
  buttonTestId,
  panelTestId,
  children,
}: {
  line: string;
  lineClassName?: string;
  className?: string;
  lineTestId?: string;
  buttonTestId: string;
  panelTestId: string;
  children: ReactNode;
}) {
  const t = useT();
  const gap = useGap();
  const panel = useId();
  const [open, setOpen] = useState(false);
  const label = t("agents.connect.details");
  return (
    <div className={className}>
      <p data-testid={lineTestId} className={lineClassName}>
        {line}
        {gap(line, label)}
        <button
          type="button"
          data-testid={buttonTestId}
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
          className={setupLinkClass}
        >
          {label}
        </button>
      </p>
      {open && (
        <div
          id={panel}
          data-testid={panelTestId}
          className="flex flex-col gap-2.5 rounded-lg px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--color-rule)]"
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** What a step has set up and works, with what changes it beside. */
export function WorksRow({
  text,
  testId,
  children,
}: {
  text: string;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-chip py-2 pr-2 pl-3 text-ui leading-5"
    >
      <span className="mr-auto inline-flex min-w-0 items-center gap-2 text-ink">
        <CheckLineIcon aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </span>
      {children}
    </div>
  );
}
