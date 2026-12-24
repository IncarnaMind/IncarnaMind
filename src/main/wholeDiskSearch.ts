const FROM_THE_ROOT =
  /(?:^|[\s;&|(])find\s+(?:-[A-Za-z]+\s+)*(["']?)\/\1(?=[\s;&|)]|$)(?![^;&|]*-maxdepth)/;

/**
 * The refusal of a `find` from the root, which takes minutes and brings up macOS's questions about
 * the User's folders (#5080); null for any other command.
 */
export const wholeDiskSearchRefusal = (command: string): Record<string, unknown> | null =>
  FROM_THE_ROOT.test(command)
    ? {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Not run: searching the whole disk takes minutes. The User's Documents and other Notes are in the working folder, at the paths given. Look for anything else in the folder it would be in.",
        },
      }
    : null;
