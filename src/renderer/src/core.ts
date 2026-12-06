import type { CoreBridge, CoreEventListener, CoreEventName } from "../../core/api";
import { BRIDGE_KEY, FILES_BRIDGE_KEY, type FilesBridge } from "../../shared/bridge";
import { type NoteTurnPacket, receiveNoteTurns } from "../../shared/noteTurnStream";

declare global {
  interface Window {
    /** The core's public interface (methods and events), exposed by the preload script. */
    readonly [BRIDGE_KEY]: CoreBridge;
    /** File helpers that need Electron, exposed by the preload script. */
    readonly [FILES_BRIDGE_KEY]: FilesBridge;
  }
}

const bridge = window[BRIDGE_KEY];
const receiveNoteTurn = receiveNoteTurns();
const noteTurnListeners = new Set<CoreEventListener<"agents.noteTurn">>();
let listeningForNoteTurns = false;
function tellNoteTurn(packet: NoteTurnPacket): void {
  const event = receiveNoteTurn(packet);
  for (const listener of noteTurnListeners) {
    try {
      listener(event);
    } catch (error) {
      console.error(error);
    }
  }
}

/** The only way the UI reaches the core. */
export const core: CoreBridge = bridge
  ? Object.setPrototypeOf(
      {
        on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>) {
          if (event !== "agents.noteTurn") return bridge.on(event, listener);
          const entry = listener as CoreEventListener<"agents.noteTurn">;
          noteTurnListeners.add(entry);
          if (!listeningForNoteTurns) {
            bridge.on("agents.noteTurn", tellNoteTurn);
            listeningForNoteTurns = true;
          }
          return () => noteTurnListeners.delete(entry);
        },
      },
      bridge,
    )
  : bridge;

/** Turns dropped or picked files into the paths `core.addDocuments` takes. */
export const files: FilesBridge = window[FILES_BRIDGE_KEY];
