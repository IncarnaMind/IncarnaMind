import { heardOwnAiStart } from "./askedAgent";
import { askFirstAgent } from "./askYourAi";
import { core } from "./core";
import { useAppStore } from "./store";

/**
 * A Check with no model set up goes to the User's own AI at once (#3587): in the background where
 * their command-line AI can run it (#3606), else by the link. Whether it went.
 */
export async function askToCheck(mindId: string): Promise<boolean> {
  try {
    const start = await core.checkItem({ item: { kind: "note", mindId } });
    if (start.kind === "own-ai" && heardOwnAiStart(mindId, start.start)) return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
  return (await askFirstAgent(mindId, { kind: "check" })) === "asked";
}
