// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput } from "../../../../core/api";
import { ArtifactListRow } from "./ArtifactListRow";

export function ArtifactListRows({
  items,
  selectedId,
  onSelect,
}: {
  items: readonly AiOutput[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const lastId = items.at(-1)?.id;
  return (
    <ul data-testid="artifacts-rows" className="m-0 list-none p-0">
      {items.map((item) => (
        <li key={item.id}>
          <ArtifactListRow
            item={item}
            isSelected={selectedId === item.id}
            showDivider={item.id !== lastId}
            onSelect={onSelect}
          />
        </li>
      ))}
    </ul>
  );
}
