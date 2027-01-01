/** An AI program of the User's as it was last looked for: what a problem report says of it. */
export interface ProgramSeen {
  program: string;
  state: string;
  version: string | null;
}

/** This run's, by program: the log has them too, but a report needs them when it can't be read. */
export const programsSeen = new Map<string, ProgramSeen>();
