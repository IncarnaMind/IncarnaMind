import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import { closeLateWindows, quitUnderWay } from "../../src/main/quitUnderWay";

const held = () => ({
  defaultPrevented: false,
  preventDefault() {
    this.defaultPrevented = true;
  },
});

/** Electron's app and its windows, as far as a quit goes. */
function running() {
  const app = new EventEmitter();
  const windows: Window[] = [];
  class Window extends EventEmitter {
    /** The User's or the system's close, which a listener may hold. */
    close() {
      const event = held();
      this.emit("close", event);
      if (!event.defaultPrevented) this.destroy();
    }
    destroy() {
      windows.splice(windows.indexOf(this), 1);
      this.emit("closed");
    }
  }
  const quitting = quitUnderWay(app as unknown as Parameters<typeof quitUnderWay>[0]);
  closeLateWindows(
    app as unknown as Parameters<typeof closeLateWindows>[0],
    quitting,
    () => windows as unknown as ReturnType<Parameters<typeof closeLateWindows>[2]>,
  );
  return {
    windows,
    quitting,
    open() {
      const window = new Window();
      windows.push(window);
      app.emit("browser-window-created", {}, window);
      return window;
    },
    askToQuit() {
      const event = held();
      app.emit("before-quit", event);
      return event;
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

test("a window opened while the app quits doesn't keep it running once the User's windows are gone (#1741)", async () => {
  const { windows, open, askToQuit } = running();
  const main = open();
  askToQuit();
  const recorder = open();
  await settled();
  expect(windows).toEqual([main, recorder]);

  main.close();
  await settled();
  expect(windows).toEqual([]);

  open();
  await settled();
  expect(windows).toEqual([]);
});

test("a quit called off leaves every window open, those opened meanwhile too", async () => {
  const { windows, quitting, open, askToQuit } = running();
  const main = open();
  main.once("close", (event) => event.preventDefault());
  askToQuit();
  const recorder = open();
  main.close();
  expect(quitting()).toBe(false);
  main.close();
  await settled();
  expect(windows).toEqual([recorder]);

  askToQuit().preventDefault();
  expect(quitting()).toBe(false);
  const next = open();
  await settled();
  expect(windows).toEqual([recorder, next]);
});
