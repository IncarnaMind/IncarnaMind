/** Official download page for Git for Windows, which Claude Code requires on Windows. */
export const GIT_FOR_WINDOWS_URL = "https://git-scm.com/downloads/win";

/** Words Anthropic's Windows Claude Code binary prints when Git Bash is missing. */
const GIT_BASH_ERROR_RE =
  /requires git-bash|CLAUDE_CODE_GIT_BASH_PATH|Git for Windows is required/i;

/** Whether installer or CLI output says Claude Code on Windows is missing Git for Windows. */
export const mentionsMissingGitBash = (text: string): boolean => GIT_BASH_ERROR_RE.test(text);
