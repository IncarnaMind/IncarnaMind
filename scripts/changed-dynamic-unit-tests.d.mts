export function stripComments(source: string): string;
export function findDynamicUnitTestsForChanges(
  changedFiles: readonly string[],
  rootDir?: string,
): string[];
