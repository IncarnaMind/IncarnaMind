export const messages = {
  "error.restore.deletedPermanently": "“{name}” was deleted permanently, so it can’t be restored.",
  "error.restore.documentBack": "“{name}” is in the Library again, so it can’t be restored.",
  "error.restore.documentGone": "That Document was deleted. Restore it first.",
  "error.restore.expired":
    "“{name}” was deleted more than {days} days ago, so it can’t be restored.",
  "error.restore.folderGone": "The Folder “{name}” was deleted. Restore it first.",
  "error.restore.folderLimit":
    "The Library holds up to 100 Folders. Delete one, then restore this one.",
  "error.restore.folderNameTaken":
    "There is another Folder named “{name}” now. Rename it, then restore this one.",
  "error.restore.notDeleted": "“{name}” isn’t deleted, so it can’t be deleted permanently.",
  "error.restore.tagGone": "The Tag “{name}” was deleted. Restore it first.",
  "error.restore.tagNameTaken":
    "There is another Tag named “{name}” now. Rename it, then restore this one.",
  "error.restore.unknown": "That isn’t in Recently deleted.",
  "error.restore.unlinked":
    "“{name}” can’t be restored: the Linked folder it was in has been unlinked.",
} as const satisfies Record<string, string>;
