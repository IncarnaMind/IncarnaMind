import type { LayoutTab } from "../../../../core/api";
import { focusTabContent } from "../../tabFocus";
import { AllPage } from "../all/AllPage";
import { CanvasTab } from "../canvases/CanvasTab";
import { FigureScheduleTab } from "../figures/FigureScheduleTab";
import { HomePane } from "../home/HomePane";
import { PanelBoundary } from "../PanelBoundary";
import { DocumentTab } from "./DocumentTab";
import { DrawnItemGate } from "./DrawnItemGate";
import { MindTab } from "./MindTab";
import { TabPlaceContext } from "./tabItems";

/** What a tab shows in its group. */
export function TabContent({ tab, groupId }: { tab: LayoutTab; groupId: string }) {
  return (
    <TabPlaceContext.Provider value={{ tabId: tab.id, groupId }}>
      {/* A tab that fails leaves the tabs beside it as they were; what it shows next starts clean (#1732). */}
      <PanelBoundary
        key={contentKey(tab)}
        name="tab"
        tabId={tab.id}
        shows={JSON.stringify(tab.item)}
        onReloaded={() => focusTabContent(tab.id)}
      >
        {tab.item.kind === "mind" ? (
          // Keyed, so another Mind starts a fresh title field and editor.
          <DrawnItemGate kind="mind" id={tab.item.mindId}>
            <MindTab key={`${tab.id}:${tab.item.mindId}`} mindId={tab.item.mindId} />
          </DrawnItemGate>
        ) : tab.item.kind === "figures" ? (
          <FigureScheduleTab key={`${tab.id}:${tab.item.mindId}`} mindId={tab.item.mindId} />
        ) : tab.item.kind === "library" ? (
          <AllPage />
        ) : tab.item.kind === "home" ? (
          <HomePane />
        ) : tab.item.kind === "canvas" ? (
          <DrawnItemGate kind="canvas" id={tab.item.canvasId}>
            <CanvasTab key={`${tab.id}:${tab.item.canvasId}`} canvasId={tab.item.canvasId} />
          </DrawnItemGate>
        ) : (
          <DocumentTab key={tab.id} tab={tab} />
        )}
      </PanelBoundary>
    </TabPlaceContext.Provider>
  );
}

/** What draws a tab's content afresh: another Note, schedule or canvas in it; a Document keeps its viewer. */
function contentKey(tab: LayoutTab): string {
  const { item } = tab;
  if (item.kind === "mind" || item.kind === "figures") return `${tab.id}:${item.mindId}`;
  if (item.kind === "canvas") return `${tab.id}:${item.canvasId}`;
  return tab.id;
}
