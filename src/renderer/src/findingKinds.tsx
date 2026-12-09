import type { Editor } from "@tiptap/core";
import type { LibrarySnapshot } from "../../core/api";
import type { CommandId } from "../../shared/commands";
import { displayName } from "../../shared/documentNames";
import { isListedMind } from "../../shared/listedMinds";
import { mindName } from "../../shared/naming";
import { useCanvases } from "./canvases";
import { commands } from "./commands/registry";
import { mindInFront } from "./commands/targets";
import {
  ConversationLineIcon,
  DocumentLineIcon,
  FolderLineIcon,
  MindLineIcon,
  OutlineToggleIcon,
} from "./components/icons";
import { TagDot } from "./components/TagColour";
import { conversationLabel, openConversation, useConversations } from "./conversations";
import { nameWithPlace, placesOf } from "./documentPlaces";
import { noteTabsOf, openNoteTab } from "./editor/noteTabs";
import { mindIdOf, onMindEditorOpen, openMindEditors, whenMindEditor } from "./editor/openEditors";
import { KIND_LABELS } from "./fileInfo";
import { type FoundObject, findable } from "./finding";
import { folderCounts } from "./libraryPage";
import { isListedDocument } from "./meetingTranscript";
import { noteTabOf, noteTabRef, tabName } from "./noteTabs";
import type { ObjectRef, Translate } from "./objects";
import { hiddenForOwnAiNow } from "./ownAiPanel";
import { useAppStore } from "./store";

type AppState = ReturnType<typeof useAppStore.getState>;

const store = () => useAppStore.getState();

const openWith = (id: CommandId, ref: ObjectRef) =>
  commands.run(id, { selection: [], focus: ref, surface: "palette" });

/** Calls `changed` when what `pick` reads of the store changes. */
const onStore =
  (...pick: ((state: AppState) => unknown)[]) =>
  (changed: () => void) =>
    useAppStore.subscribe((state, before) => {
      if (pick.some((read) => read(state) !== read(before))) changed();
    });

const folderNames = (library: LibrarySnapshot | null) =>
  new Map(library?.groups.map((folder) => [folder.id, folder.name]));

const withFolder = (kind: string, folder: string | undefined) =>
  folder ? `${kind} · ${folder}` : kind;

const count = (t: Translate, n: number, one: "library.count.one", many: "library.count") =>
  t(n === 1 ? one : many, { count: n });

findable.register({
  kind: "mind",
  group: { id: "minds", title: "palette.group.minds" },
  objects(t) {
    const { minds, library } = store();
    const folders = folderNames(library);
    return minds.filter(isListedMind).map(
      (mind): FoundObject => ({
        ref: { kind: "mind", id: mind.id },
        name: mindName(mind) || t("mind.untitled"),
        meta: withFolder(
          t("palette.kind.mind"),
          mind.folderId ? folders.get(mind.folderId) : undefined,
        ),
        icon: (className) => <MindLineIcon className={className} />,
      }),
    );
  },
  subscribe: onStore(
    (state) => state.minds,
    (state) => state.library,
  ),
  open: (ref) => openWith("mind.open", ref),
});

findable.register({
  kind: "canvas",
  group: { id: "canvases", title: "palette.group.canvases" },
  objects(t) {
    const folders = folderNames(store().library);
    return useCanvases.getState().canvases.map(
      (canvas): FoundObject => ({
        ref: { kind: "canvas", id: canvas.id },
        name: canvas.title || t("canvas.untitled"),
        meta: withFolder(
          t("palette.kind.canvas"),
          canvas.folderId ? folders.get(canvas.folderId) : undefined,
        ),
        icon: (className) => <DocumentLineIcon kind="html" className={className} />,
      }),
    );
  },
  subscribe(changed) {
    const stopList = useCanvases.subscribe((state, before) => {
      if (state.canvases !== before.canvases) changed();
    });
    const stopFolders = onStore((state) => state.library)(changed);
    return () => {
      stopList();
      stopFolders();
    };
  },
  open: (ref, { inTab }) => openWith(inTab ? "canvas.openTab" : "canvas.open", ref),
});

/** What the tabs of every Note open in an editor are now: whether ⌘K's list of them changed. */
const tabsNow = () =>
  openMindEditors()
    .map((editor) =>
      noteTabsOf(editor.state)
        .tabs.map((tab) => `${tab.id ?? ""}\u0000${tab.title}`)
        .join("\u0001"),
    )
    .join("\u0002");

// The tabs of the Notes open (#3414), found by their titles; one opens its Note, then the tab.
findable.register({
  kind: "noteTab",
  group: { id: "noteTabs", title: "palette.group.noteTabs" },
  objects(t) {
    const seen = new Set<string>();
    return [...openMindEditors()].flatMap((editor) => {
      const mindId = mindIdOf(editor);
      if (!mindId || seen.has(mindId)) return [];
      seen.add(mindId);
      const mind = store().minds.find((each) => each.id === mindId);
      const note = mind ? mindName(mind) || t("mind.untitled") : undefined;
      return noteTabsOf(editor.state).tabs.map(
        (tab, index): FoundObject => ({
          ref: noteTabRef(mindId, tab),
          name: tabName(tab, index, t),
          meta: withFolder(t("palette.kind.noteTab"), note),
          icon: (className) => <OutlineToggleIcon className={className} />,
        }),
      );
    });
  },
  subscribe(changed) {
    let last = tabsNow();
    const check = () => {
      const now = tabsNow();
      if (now === last) return;
      last = now;
      changed();
    };
    const watched = new Set<Editor>();
    const watch = (editor: Editor) => {
      if (watched.has(editor)) return;
      watched.add(editor);
      editor.on("transaction", check);
    };
    for (const editor of openMindEditors()) watch(editor);
    const stopOpen = onMindEditorOpen((_mindId, editor) => {
      watch(editor);
      check();
    });
    return () => {
      stopOpen();
      for (const editor of watched) editor.off("transaction", check);
    };
  },
  open: async (ref) => {
    const mindId = ref.id.slice(0, ref.id.indexOf("/"));
    if (!mindId) return;
    if (mindInFront() !== mindId) store().openMind(mindId);
    const editor = await whenMindEditor(mindId, 3_000);
    const found = editor ? noteTabOf(ref) : null;
    if (found) openNoteTab(found.editor, found.index, { focus: true });
  },
});

findable.register({
  kind: "conversation",
  group: { id: "conversations", title: "palette.group.conversations" },
  objects(t) {
    if (hiddenForOwnAiNow()) return [];
    const folders = folderNames(store().library);
    return useConversations.getState().list.map(
      (conversation): FoundObject => ({
        ref: { kind: "conversation", id: conversation.id },
        name: conversationLabel(conversation),
        meta: withFolder(
          t("palette.kind.conversation"),
          conversation.folderId ? folders.get(conversation.folderId) : undefined,
        ),
        icon: (className) => <ConversationLineIcon className={className} />,
      }),
    );
  },
  subscribe(changed) {
    const stopList = useConversations.subscribe((state, before) => {
      if (state.list !== before.list) changed();
    });
    const stopFolders = onStore((state) => state.library)(changed);
    return () => {
      stopList();
      stopFolders();
    };
  },
  open: (ref) => openConversation(ref.id),
});

findable.register({
  kind: "document",
  group: { id: "documents", title: "palette.group.documents" },
  objects(t) {
    const { documents, library, linkedFolders } = store();
    const folders = folderNames(library);
    const folderOf = new Map(library?.assignments.map((each) => [each.documentId, each.groupId]));
    const places = placesOf(documents, linkedFolders);
    return documents.filter(isListedDocument).map((document): FoundObject => {
      const groupId = folderOf.get(document.id);
      return {
        ref: { kind: "document", id: document.id },
        name: nameWithPlace(displayName(document), places.get(document.id) ?? null),
        meta: withFolder(t(KIND_LABELS[document.kind]), groupId ? folders.get(groupId) : undefined),
        icon: (className) => <DocumentLineIcon kind={document.kind} className={className} />,
      };
    });
  },
  subscribe: onStore(
    (state) => state.documents,
    (state) => state.library,
    (state) => state.linkedFolders,
  ),
  open: (ref, { inTab }) => openWith(inTab ? "document.openTab" : "document.open", ref),
});

findable.register({
  kind: "folder",
  group: { id: "foldersAndTags", title: "palette.group.foldersAndTags" },
  objects(t) {
    const { library, documents } = store();
    const inFolder = folderCounts(library?.groups ?? [], documents, library?.assignments ?? []);
    return (library?.groups ?? []).map(
      (folder): FoundObject => ({
        ref: { kind: "folder", id: folder.id },
        name: folder.name,
        meta: `${t("palette.kind.folder")} · ${count(t, inFolder.get(folder.id) ?? 0, "library.count.one", "library.count")}`,
        icon: (className) => <FolderLineIcon className={className} />,
      }),
    );
  },
  subscribe: onStore(
    (state) => state.library,
    (state) => state.documents,
  ),
  open: (ref) => openWith("folder.open", ref),
});

findable.register({
  kind: "tag",
  group: { id: "foldersAndTags", title: "palette.group.foldersAndTags" },
  objects(t) {
    const { tags, documents } = store();
    const tagged = new Map<string, number>();
    for (const document of documents) {
      for (const link of document.tags) tagged.set(link.tagId, (tagged.get(link.tagId) ?? 0) + 1);
    }
    return tags.map((tag): FoundObject => {
      const n = tagged.get(tag.id) ?? 0;
      return {
        ref: { kind: "tag", id: tag.id },
        name: tag.name,
        meta: `${t("palette.kind.tag")} · ${t(n === 1 ? "palette.tag.count.one" : "palette.tag.count", { count: n })}`,
        icon: (className) => (
          <span aria-hidden="true" className={`flex items-center justify-center ${className}`}>
            <TagDot colour={tag.colour} />
          </span>
        ),
      };
    });
  },
  subscribe: onStore(
    (state) => state.tags,
    (state) => state.documents,
  ),
  open: (ref) => openWith("tag.open", ref),
});
