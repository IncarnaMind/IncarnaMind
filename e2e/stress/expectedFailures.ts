/**
 * Tracks scripted `fail-halfway` asks started by the walk so their expected error log lines
 * (`agents.ownAiConversation.ended problem=failed` and the Claude Code warn line) are matched
 * 1-to-1 against the ask that started them, regardless of how many steps pass before it lands.
 */
export class ExpectedFailHalfwayTracker {
  private pendingEnded = 0;
  private pendingWarn = 0;

  start(): void {
    this.pendingEnded += 1;
    this.pendingWarn += 1;
  }

  reset(): void {
    this.pendingEnded = 0;
    this.pendingWarn = 0;
  }

  consumeLogLine(line: string): boolean {
    if (line.includes("agents.ownAiConversation.ended problem=failed") && this.pendingEnded > 0) {
      this.pendingEnded -= 1;
      return true;
    }
    if (line.includes("A request of the User's own Claude Code failed:") && this.pendingWarn > 0) {
      this.pendingWarn -= 1;
      return true;
    }
    return false;
  }
}
