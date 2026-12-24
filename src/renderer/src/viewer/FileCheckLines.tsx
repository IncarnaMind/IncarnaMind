import { coverageOf } from "../editor/claimChecks";
import { LinkedPagesLine } from "../editor/LinkedPagesLine";
import { UncoveredLine } from "../editor/UncoveredLine";
import type { FileCheckView } from "../fileCheck";
import { FixedSinceLine } from "./FixedSinceLine";

/** What a file's check card says of the whole check above its rows: the pages the file links to that are missing, how little it covered, and what a new version put right. */
export function FileCheckLines({ file, problem }: { file: FileCheckView; problem: boolean }) {
  const covered = coverageOf(file.evaluation?.claims ?? []);
  return (
    <>
      <LinkedPagesLine targetId={file.checkDoc.targetId} pages={file.linkedPages} />
      {!problem && covered.mostlyUncovered && <UncoveredLine className="mind-health-line" />}
      <FixedSinceLine file={file} />
    </>
  );
}
