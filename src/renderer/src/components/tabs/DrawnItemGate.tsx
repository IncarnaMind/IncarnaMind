import { type ReactNode, useContext, useState } from "react";
import type { DrawnItem } from "../../../../shared/drawnItem";
import { sameItem } from "../../../../shared/drawnItem";
import { files } from "../../core";
import { useT } from "../../i18n";
import { openStopped, useStoppedItems } from "../../stoppedItems";
import { canOpenExternally, useOpenExternally } from "../../viewer/openExternally";
import { ViewerFrameContext, ViewerHeader } from "../../viewer/ViewerHeader";
import { ViewerMessage } from "../../viewer/ViewerMessage";
import type { ProblemAction } from "../ProblemLine";

const STOPPED = {
  document: "viewer.stopped.file",
  mind: "viewer.stopped.note",
  canvas: "canvas.stopped.lastTime",
} as const;

/** Draws a tab's item, unless drawing it stopped its page the last time: then the User is asked first. */
export function DrawnItemGate({ kind, id, children }: DrawnItem & { children: ReactNode }) {
  const stopped = useStoppedItems(
    ({ items }) => items && items.some((each) => sameItem(each, { kind, id })),
  );
  if (stopped === null) return null;
  if (stopped) return <StoppedItem kind={kind} id={id} />;
  return (
    <Announced key={`${kind}:${id}`} kind={kind} id={id}>
      {children}
    </Announced>
  );
}

function Announced({ kind, id, children }: DrawnItem & { children: ReactNode }) {
  // Said before anything is drawn: a page that stops while it draws says nothing any more.
  // A Canvas draws in a page of its own, which the main process follows itself.
  useState(() => kind !== "canvas" && files.drawing({ kind, id }));
  return children;
}

function StoppedItem(item: DrawnItem) {
  const t = useT();
  const { document } = useContext(ViewerFrameContext);
  const external = useOpenExternally(document);
  const inItsApp: ProblemAction | undefined =
    document && canOpenExternally(document)
      ? { label: t("library.fix.open"), testId: "stopped-item-external", onClick: external.open }
      : undefined;
  const { problem } = external;
  return (
    <>
      {item.kind === "document" && <ViewerHeader />}
      <ViewerMessage
        testId="stopped-item"
        tone="error"
        action={{
          label: t("viewer.stopped.open"),
          testId: "stopped-item-open",
          onClick: () => openStopped(item),
        }}
        also={inItsApp}
      >
        {problem ? (
          <span title={problem.fullMessage}>{problem.message}</span>
        ) : (
          t(STOPPED[item.kind])
        )}
      </ViewerMessage>
    </>
  );
}
