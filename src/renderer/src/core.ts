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
const askedErrors = new WeakSet<object>();
const userEvents = new Set(["click", "pointerup", "keydown", "drop", "submit", "change"]);

export function wasAskedError(error: unknown): boolean {
  return typeof error === "object" && error !== null && askedErrors.has(error);
}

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
const original: CoreBridge = bridge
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

const wrappedMethods = new WeakMap<object, (...args: unknown[]) => unknown>();

export const core: CoreBridge = original
  ? new Proxy(original, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== "function" || property === "on") return value;
        const existing = wrappedMethods.get(value);
        if (existing) return existing;
        const wrapped = (...args: unknown[]) => {
          const event = globalThis.event;
          const asked = event?.isTrusted === true && userEvents.has(event.type);
          const result: unknown = Reflect.apply(value, target, args);
          if (!asked || !(result instanceof Promise)) return result;
          return result.catch((error: unknown) => {
            if (typeof error === "object" && error !== null) askedErrors.add(error);
            throw error;
          });
        };
        wrappedMethods.set(value, wrapped);
        return wrapped;
      },
    })
  : original;

/** Turns dropped or picked files into the paths `core.addDocuments` takes. */
export const files: FilesBridge = window[FILES_BRIDGE_KEY];
