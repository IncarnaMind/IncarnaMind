export const messages = {
  "object.copy": "Copy",
  "object.deleted": "Moved “{name}” to Recently deleted",
  "object.deleted.documents": "Moved {count} Documents to Recently deleted",
  "object.deleted.items": "Moved {count} items to Recently deleted",
  "object.deleting.count": "Moving {count} items to Recently deleted…",
  "object.deleting.documents": "Moving {count} Documents to Recently deleted…",
  "object.removed.keepsFile": "Removed “{name}” from IncarnaMind. The file stays in “{folder}”.",
  "object.renamed": "Renamed to “{name}”",
  "object.restored": "Restored “{name}”",
  "object.restored.count": "Restored {count} items",
  "object.restoredTo": "Restored “{name}” to {folder}",
  "object.restoring.count": "Restoring {count} items…",
} as const satisfies Record<string, string>;
