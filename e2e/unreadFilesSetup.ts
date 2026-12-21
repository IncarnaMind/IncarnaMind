export interface CloseableApp {
  app: { close(): Promise<void> };
}

/** Launches the app and runs setup; closes Electron before propagating any setup error. */
export async function launchAndSetUp<T extends CloseableApp>(
  launch: () => Promise<T>,
  setup: (running: T) => Promise<void>,
): Promise<T> {
  const running = await launch();
  try {
    await setup(running);
    return running;
  } catch (error) {
    try {
      await running.app.close();
    } catch (closeError) {
      console.error("Failed to close Electron after setup error:", closeError);
    }
    throw error;
  }
}
