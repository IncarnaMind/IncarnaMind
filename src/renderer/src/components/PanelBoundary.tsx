import {
  Component,
  type CSSProperties,
  createElement,
  type ErrorInfo,
  type ReactNode,
  useEffect,
} from "react";
import { create } from "zustand";
import type { PanelName } from "../../../shared/panels";
import { logPanelFailure } from "../errorLog";
import { translateNow } from "../i18n";
import { ProblemLine, ProblemMark } from "./ProblemLine";

/** What stands in for a panel that failed when the panel's own box is drawn by the panel. */
export interface PanelFrame {
  tag?: "aside";
  className: string;
  style?: CSSProperties | undefined;
  attributes?: Record<string, string | undefined>;
}

/** A test makes a panel fail by name (`window.incarnamindTestHooks.failPanel`). */
export const usePanelFault = create<{
  failing: PanelName | null;
  /** Only this tab's content fails; null: every panel of the name. */
  tabId: string | null;
  inEffect: boolean;
}>()(() => ({ failing: null, tabId: null, inEffect: false }));

const NO_FAULT = { failing: null, tabId: null, inEffect: false } as const;

function Fault({ name, tabId }: { name: PanelName; tabId: string | undefined }): null {
  const fault = usePanelFault((state) =>
    state.failing === name && (state.tabId === null || state.tabId === tabId)
      ? state.inEffect
        ? "effect"
        : "draw"
      : null,
  );
  useEffect(() => {
    if (fault === "effect") throw new Error(`The ${name} panel was made to fail in an effect.`);
  }, [fault, name]);
  if (fault === "draw") throw new Error(`The ${name} panel was made to fail.`);
  return null;
}

function PanelFailed({
  name,
  frame,
  onReload,
}: {
  name: PanelName;
  frame: PanelFrame | undefined;
  onReload(): void;
}) {
  const line = (
    <div
      data-testid="panel-failed"
      data-panel={name}
      className={name === "overlays" ? "" : "max-w-sm px-6 text-center"}
    >
      <ProblemLine
        action={{ label: translateNow("panel.reload"), onClick: onReload, testId: "panel-reload" }}
      >
        <ProblemMark />
        {translateNow(name === "window" ? "panel.failed.window" : "panel.failed")}
      </ProblemLine>
    </div>
  );
  if (frame) {
    return createElement(
      frame.tag ?? "div",
      {
        ...frame.attributes,
        className: `${frame.className} items-center justify-center`,
        style: frame.style,
      },
      line,
    );
  }
  if (name === "overlays") {
    return (
      <div className="fixed top-16 left-1/2 z-20 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg bg-sheet px-4 py-2.5 shadow-popover">
        {line}
      </div>
    );
  }
  const fills = name === "window" ? "h-screen w-screen bg-frame" : "h-full w-full";
  return <div className={`flex items-center justify-center ${fills}`}>{line}</div>;
}

interface PanelBoundaryProps {
  name: PanelName;
  children?: ReactNode;
  frame?: PanelFrame;
  /** The tab whose content this is: a test can fail it alone. */
  tabId?: string;
  /** What the panel shows: when it shows something else, a failed panel draws again (#1732). */
  shows?: string;
  /** After Reload has drawn the panel again: where the focus goes back to (#1732). */
  onReloaded?: () => void;
}

/**
 * One part of the window, the sidebar, the card, the assistant, the overlays or the whole
 * window, that fails while it draws and leaves the rest as it was (#1500). In its place stands
 * one line, "This panel stopped working · Reload". Reload draws the panel again in place, so
 * what the stores hold (a draft, the conversation) is kept; for the window itself it loads the
 * page again. The error goes to the log, with its stack, as one nothing caught does.
 */
export class PanelBoundary extends Component<PanelBoundaryProps, { failed: boolean }> {
  override state = { failed: false };
  private reloading = false;

  static getDerivedStateFromError(): { failed: true } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    logPanelFailure(this.props.name, error, info.componentStack ?? "");
  }

  override componentDidUpdate(previous: PanelBoundaryProps): void {
    if (this.state.failed && previous.shows !== this.props.shows) {
      this.reloading = false;
      this.setState({ failed: false });
    } else if (this.reloading && !this.state.failed) {
      // Only once the panel has drawn: a Reload that fails again leaves the focus on Reload.
      this.reloading = false;
      this.props.onReloaded?.();
    }
  }

  private reload = (): void => {
    usePanelFault.setState(NO_FAULT);
    if (this.props.name === "window") window.location.reload();
    else {
      this.reloading = true;
      this.setState({ failed: false });
    }
  };

  override render(): ReactNode {
    const { name, children, frame, tabId } = this.props;
    if (this.state.failed) return <PanelFailed name={name} frame={frame} onReload={this.reload} />;
    return (
      <>
        <Fault name={name} tabId={tabId} />
        {children}
      </>
    );
  }
}
