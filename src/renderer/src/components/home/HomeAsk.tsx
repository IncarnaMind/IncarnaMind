import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { MAX_NOTE_ASK_CHARS } from "../../../../shared/noteAsk";
import { hasSearchScope, NO_SCOPE } from "../../../../shared/searchScope";
import {
  agentReachesScopeForNote,
  agentReachesScopeItems,
  folderByDocumentMap,
  targetFolderForScope,
} from "../../askScopeReach";
import {
  askFirstAgent,
  noteAgentsNow,
  ownAiRunsHereNow,
  useConnectedAgentsRead,
  useOwnAiRunsHere,
  useReadAgentsToAsk,
} from "../../askYourAi";
import { menuKeysLabel } from "../../commands/keymap";
import { commands } from "../../commands/registry";
import { core } from "../../core";
import { withKeys } from "../../editor/withShortcut";
import { clearHomeAskFocus, setHomeAskScope, useHomeView } from "../../home";
import { useLanguage, useT } from "../../i18n";
import { askInNote, setNoteDraft } from "../../ownAiInNote";
import { runsInBackground } from "../../ownAiPanel";
import { useAppStore } from "../../store";
import { AskScopeChips, useResolvedScopeItems } from "../AskScopeChips";
import { AskArrowIcon, FilePlusIcon, FolderLineIcon, MindLineIcon } from "../icons";
import { NewMenu } from "../NewMenu";
import { NoAiLine } from "../NoAiLine";
import { ProblemLine, ProblemMark } from "../ProblemLine";
import { TypingTextarea } from "../TypingTextarea";
import { buttonStyle } from "../ui";

/**
 * The Note made for an ask that never went: the User didn't make it, so none of it waits in
 * Recently deleted.
 */
async function discardNote(mindId: string): Promise<void> {
  await core.deleteMind(mindId);
  await core.deletePermanently([{ kind: "mind", id: mindId }]);
}

/**
 * Home's one input and its three ways to start (#3791): asking there starts a Note in no Folder and
 * asks the User's own AI in it, as its own input does; with none that may read a new note, one line
 * says so, as a Note's own input does. The words stay until the ask has gone; the Note opens then.
 * Add files…, Link a folder… and New note sit under it. With no AI app connected and no model set
 * up there is no input that can't answer (#3767): Add files… is the one black button while Home is
 * empty, and while Home is `starting` one line under the buttons says to connect an AI; once it
 * has Notes, the line stands at Home's foot (`HomeFootConnect`).
 */
export function HomeAsk({ starting, empty }: { starting: boolean; empty: boolean }) {
  const t = useT();
  const language = useLanguage();
  const limitId = useId();
  const deletedId = useId();
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(null);
  const runsHere = useOwnAiRunsHere();
  const pickDocuments = useAppStore((state) => state.pickDocuments);
  const addLinkedFolder = useAppStore((state) => state.addLinkedFolder);
  const openSettings = useAppStore((state) => state.openSettings);
  const library = useAppStore((state) => state.library);
  const askScope = useHomeView((state) => state.askScope);
  const askFocusSeq = useHomeView((state) => state.askFocusSeq);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const words = useHomeView((state) => state.askWords);
  const sending = useHomeView((state) => state.askSending);
  // An ask the core found no AI to read, though one seemed to: said as when none may, the words kept.
  const [refused, setRefused] = useState(false);
  const newMind = commands.get("mind.new");
  const newMindKeys = newMind ? menuKeysLabel(newMind) : null;
  const groups = library?.groups ?? [];
  const folderByDoc = folderByDocumentMap(library?.assignments);
  const activeScope = askScope && hasSearchScope(askScope) ? askScope : null;
  const items = useResolvedScopeItems(activeScope ?? NO_SCOPE);
  const allDeleted = items.length > 0 && items.every((item) => item.deleted);
  const readers = agents
    ? agents.filter((each) => agentReachesScopeForNote(each, activeScope, groups, folderByDoc))
    : null;
  const agent = readers?.find((each) => runsInBackground(each, runsHere)) ?? readers?.[0] ?? null;
  const agentRunsInNote =
    agent !== null &&
    (noteAgentsNow(null).some((each) => each.id === agent.id) || runsInBackground(agent, runsHere));
  const trimmedLength = words.trim().length;
  const tooLong = agentRunsInNote && trimmedLength > MAX_NOTE_ASK_CHARS;
  const blocked = trimmedLength === 0 || tooLong || allDeleted || sending;
  const cantRead = agents !== null && agents.length > 0 && (refused || agent === null);
  // The one Document asked about is the AI's to read; a new note in no Folder isn't (#4292).
  const readsDocument =
    activeScope?.documentIds.length === 1 &&
    activeScope.folderIds.length === 0 &&
    activeScope.tagIds.length === 0 &&
    (agents ?? []).some((each) => agentReachesScopeItems(each, activeScope, groups, folderByDoc));
  const noAi = agents !== null && agents.length === 0;
  const placeholder = agent ? t("home.ask.placeholder", { agent: agent.name }) : "";

  useEffect(() => {
    if (askFocusSeq === 0 || !agent) return;
    inputRef.current?.focus();
    clearHomeAskFocus();
  }, [askFocusSeq, agent]);

  const send = async () => {
    if (blocked || !agent) return;
    const typed = words.trim();
    const runsInNote =
      noteAgentsNow(null).some((each) => each.id === agent.id) ||
      runsInBackground(agent, ownAiRunsHereNow());
    if (runsInNote && typed.length > MAX_NOTE_ASK_CHARS) return;
    useHomeView.setState({ askSending: true });
    const store = useAppStore.getState();
    let mindId: string | null = null;
    try {
      const targetFolderId = targetFolderForScope(agent, activeScope, groups, folderByDoc);
      mindId = (
        await core.createMind({
          ...(targetFolderId !== null && { folderId: targetFolderId }),
          ...(activeScope && { scope: activeScope }),
        })
      ).id;
      const went = runsInNote
        ? await askInNote(
            mindId,
            { words: typed, quote: "", selection: null, caret: "" },
            { conversationId: null, pairingId: agent.id },
          )
        : "link";
      // Started, or stopped with its problem: either way it is the Note's now, which shows it
      // with the question, as its own input does.
      const asked =
        went === "link"
          ? await askFirstAgent(
              mindId,
              { kind: "question", text: typed },
              activeScope ? { scope: activeScope } : undefined,
            )
          : went;
      if (asked === "none" || asked === "failed") {
        // Nothing went: the empty Note goes, and the words stay here to send again. Why is said
        // here: no AI may read the new note, or the failure's own notice.
        await discardNote(mindId);
        if (asked === "none" && went === "link") setRefused(true);
        return;
      }
      if (went === "problem") setNoteDraft(mindId, typed);
      store.openMind(mindId);
      useHomeView.setState((state) =>
        state.askWords === words && state.askScope === askScope
          ? { askWords: "", askScope: null }
          : state,
      );
    } catch (error) {
      if (mindId) await discardNote(mindId).catch(store.reportError);
      store.reportError(error);
    } finally {
      useHomeView.setState({ askSending: false });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  const selection = activeScope && (
    <div data-testid="home-ask-scope" className={agent ? "px-3.5 pt-0.5 pb-2.5" : "px-1"}>
      {allDeleted && (
        <p
          id={deletedId}
          role="alert"
          data-testid="home-ask-deleted"
          className="mb-2 text-small text-ink-secondary"
        >
          <ProblemMark />
          {t("scope.chip.restore")}
        </p>
      )}
      <AskScopeChips
        items={items}
        scope={activeScope}
        onChange={(next) => {
          setHomeAskScope(next);
          setRefused(false);
        }}
        testIdPrefix="home-ask-scope"
      />
    </div>
  );
  return (
    <section data-testid="home-ask" className={`mb-8 flex flex-col ${empty ? "gap-4" : "gap-3"}`}>
      {agent && (
        <div
          data-testid="home-ask-box"
          className="flex flex-col rounded-[22px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule-strong),0_1px_3px_var(--color-shadow-soft)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]"
        >
          <div className="flex items-end gap-2 py-2 pr-2 pl-[18px]">
            <TypingTextarea
              ref={inputRef}
              data-testid="home-ask-input"
              aria-label={placeholder}
              aria-invalid={tooLong || undefined}
              aria-describedby={
                [tooLong && limitId, allDeleted && deletedId].filter(Boolean).join(" ") || undefined
              }
              placeholder={placeholder}
              rows={1}
              value={words}
              onChange={(event) => {
                useHomeView.setState({ askWords: event.target.value });
                setRefused(false);
              }}
              onKeyDown={onKeyDown}
              className="max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-ui text-ink outline-none [field-sizing:content] placeholder:text-ink-meta"
            />
            <button
              type="button"
              data-testid="home-ask-send"
              aria-label={t("noteAsk.send")}
              title={t("noteAsk.send")}
              disabled={blocked}
              onClick={() => void send()}
              className="note-ask-round mb-0 size-8"
            >
              <AskArrowIcon />
            </button>
          </div>
          {tooLong && (
            <p
              id={limitId}
              role="alert"
              data-testid="home-ask-too-long"
              className="note-ask-limit px-3.5 pb-2"
            >
              <ProblemMark />
              {t("noteAsk.tooLong", {
                count: new Intl.NumberFormat(language).format(trimmedLength),
                max: new Intl.NumberFormat(language).format(MAX_NOTE_ASK_CHARS),
              })}
            </p>
          )}
          {selection}
        </div>
      )}
      {!agent && selection}
      {cantRead && agents && !allDeleted && (
        <ProblemLine
          role="status"
          testId="home-ask-cant-read"
          action={{
            label: t("meetings.notesAgent.settings"),
            testId: "home-ask-settings",
            onClick: () => openSettings("ai"),
          }}
        >
          {agents.length === 1 && agents[0]
            ? t(readsDocument ? "home.ask.cantRead.document.one" : "home.ask.cantRead.one", {
                agent: agents[0].name,
              })
            : t(readsDocument ? "home.ask.cantRead.document" : "home.ask.cantRead")}
        </ProblemLine>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="home-add-files"
          onClick={() => void pickDocuments()}
          className={buttonStyle(noAi && empty ? "primary" : "secondary")}
        >
          <FilePlusIcon aria-hidden="true" className="@max-[540px]/home:hidden" />
          {t("startGuide.documents.addFiles")}
        </button>
        <button
          type="button"
          data-testid="home-link-folder"
          onClick={() => void addLinkedFolder()}
          className={buttonStyle("secondary")}
        >
          <FolderLineIcon aria-hidden="true" className="@max-[540px]/home:hidden" />
          {t("startGuide.documents.linkFolder")}
        </button>
        <span className="flex">
          <button
            type="button"
            data-testid="home-new-mind"
            title={withKeys(t, t("menu.newMind"), newMindKeys)}
            onClick={() => void commands.run("mind.new").catch(useAppStore.getState().reportError)}
            className={`${buttonStyle("secondary")} rounded-r-none`}
          >
            <MindLineIcon aria-hidden="true" className="@max-[540px]/home:hidden" />
            {t("menu.newMind")}
          </button>
          <NewMenu place="home" />
        </span>
      </div>
      {/* With an input here, what is pasted goes in it. */}
      {agents !== null && !agent && (
        <p data-testid="home-paste" className="text-small text-ink-meta">
          {t("home.paste")}
        </p>
      )}
      {noAi && starting && <NoAiLine testId="home-ask" />}
    </section>
  );
}

/** Home's foot once it has Notes, with no AI app connected or paused: the line for its state. */
export function HomeFootConnect() {
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(null);
  if (agents === null || agents.length > 0) return null;
  return (
    <div data-testid="home-foot-ask" className="note-foot-ask px-6">
      <NoAiLine testId="home-foot" />
    </div>
  );
}
