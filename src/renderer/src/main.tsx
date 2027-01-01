import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installAgentOpened } from "./agentOpened";
import { installAppearance } from "./appearance";
import { PanelBoundary } from "./components/PanelBoundary";
import { files } from "./core";
import { installOpenNoteAgentAccept } from "./editor/openNoteAgentAccept";
import "./fonts.css";
import "./styles.css";
import "./editor/editorBase.css";
import "./forcedColors.css";
import "./components/versions/versions.css";
import { ensureLanguage } from "../../shared/i18n";
import { installErrorLog } from "./errorLog";
import { initialLanguage } from "./i18nLanguage";
import { installMotion } from "./motion";
import { installNoteDrafts } from "./noteDrafts";
import { installRateLimitWaits } from "./rateLimitWaits";
import { readStoppedItems } from "./stoppedItems";

void ensureLanguage(initialLanguage());
installErrorLog();
installRateLimitWaits();
installAgentOpened();
installNoteDrafts();
installOpenNoteAgentAccept();
readStoppedItems();
// Before the first paint: the system's Reduce motion holds until the settings say the User's choice.
installMotion();
installAppearance();

// Which title bar the window has, and whether it's full screen, for styles.css ("The title bar").
document.documentElement.dataset.titleBar = files.titleBar;
files.onFullScreenChange((fullScreen) =>
  document.documentElement.toggleAttribute("data-full-screen", fullScreen),
);

const container = document.getElementById("root");
if (!container) throw new Error("The page has no #root element.");

const root = createRoot(container);
// At once, not in a later task: the window shows with its first paint, which then has the
// app's frame (`AppShell`) rather than an empty page.
flushSync(() =>
  root.render(
    <StrictMode>
      <PanelBoundary name="window">
        <App />
      </PanelBoundary>
    </StrictMode>,
  ),
);
