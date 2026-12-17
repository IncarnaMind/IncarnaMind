/**
 * UI hooks for the smoke tests, installed as `window.incarnamindTestHooks` only
 * when the app is launched with INCARNAMIND_TEST_HOOKS=1.
 */
import type { DocumentLocation } from "./documentViewer";
import type { PanelFaultOptions, PanelName } from "./panels";

export interface TestHooks {
  /**
   * What a Citation does: opens a Document at a page range, highlighting a
   * quote, as a preview in the group right of the Mind the User is in; with
   * no Mind in front, as a Document opened from the sidebar.
   */
  openDocument(location: DocumentLocation): void;
  /**
   * The next "Import a folder…" or "Import a zip…" in Settings → Skills gets
   * this path (null: cancelled) instead of showing the system's open dialog.
   */
  interceptSkillPicker(path: string | null): void;
  /**
   * What dropping these files and folders (absolute paths) on the window
   * does, once their paths are known: a test can't drop a folder.
   */
  addPaths(paths: string[]): Promise<void>;
  /**
   * Makes a part of the window fail while it draws, as an error in it would (#1500): it shows
   * "This panel stopped working" with Reload, and the rest stays. `tabId` fails that tab's
   * content alone; `inEffect` throws from an effect rather than while drawing (#1732).
   */
  failPanel(name: PanelName, options?: PanelFaultOptions): void;
  /**
   * The command registry as plain data, for the conformance spec (e2e/conformance.spec.ts):
   * the menu groups in order, each kind's menu as command IDs with their sections, and what
   * each command is.
   */
  registry(): {
    groups: readonly string[];
    /**
     * `group` is the index in `groups` of the group the menu draws a command in, its own or one it
     * is joined to; `more` marks a command the menu holds under More ›, not as a row of its own.
     */
    menus: Record<string, { id: string; section: number; group: number; more?: true }[]>;
    commands: Record<
      string,
      { group: string; reversible: boolean; destructive: boolean; renames: boolean }
    >;
    /** The kinds of object ⌘K finds by name. */
    found: readonly string[];
  };
  /**
   * How long an Answer may have no words before its line says how long it
   * usually takes (15 seconds), so a test needn't wait for it.
   */
  setSilentWaitMs(ms: number): void;
  /**
   * Shortens how long a Document may take to open before the viewer says it couldn't (15
   * seconds), so a test needn't wait for it.
   */
  setViewerOpenLimitMs(ms: number): void;
  /** Holds every hand edit of a deck before it reaches the core (true), or lets them go (false). */
  holdDeckWrites(hold: boolean): void;
  /** Home's Coming up shows these meetings, as a calendar would give them. */
  setComingUp(meetings: { id: string; title: string; start: string }[]): void;
  /**
   * The Library's Organize estimate line, as if a run over this many Documents would cost this
   * many US dollars: a run really costing over $1 needs a paid model.
   */
  showOrganizeEstimate(documents: number, dollars: number): void;
  /**
   * While true, the citation style picker's list of every style doesn't arrive, as on a slow
   * computer: it finds only the common styles until this is set back to false.
   */
  holdStyleCatalogue(hold: boolean): void;
  /**
   * Draws the card of the question a conversation waits on a second time, alone in a box of this
   * size at the window's top left, as a host other than the Note might (#3988); the box stays,
   * scrolled as it was, for the next question; null takes it away. The id of the question drawn;
   * null where none waits.
   */
  askCardAlone(size: { width: number; height: number } | null): string | null;
  /** How many animations are running, leaving copies of closed menus included: settled at 0. */
  motionRunning(): number;
  /** Plays every animation at this speed (0.25: four times slower), so a test can act during one. */
  setMotionSpeed(speed: number): void;
  /**
   * How each leaving copy (a closed menu fading where it was) shows now, as
   * nothing else can see them: its box, opacity, transform and its origin.
   */
  leavingCopies(): {
    box: { left: number; top: number; width: number; height: number };
    opacity: number;
    transform: string;
    origin: string;
  }[];
}
