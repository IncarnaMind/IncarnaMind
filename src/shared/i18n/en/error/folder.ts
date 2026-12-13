export const messages = {
  "error.folder.insideItself": "A Folder can’t go inside itself or one of its sub-Folders.",
  "error.folder.keepInside": "keepInside must be true or false.",
  "error.folder.lengths":
    "Use a name of 1–100 characters and a description of at most 500 characters.",
  "error.folder.limit": "The Library supports up to 100 Folders.",
  "error.folder.nameAndDescription": "Enter a Folder name and description.",
  "error.folder.nameTaken": "A Folder with this name already exists.",
  "error.folder.notFiled":
    "Nothing new was made: this work stays inside its Folder, which can’t be found now. Your notes are unchanged.",
  "error.folder.notFound": "That Folder doesn’t exist or has been deleted.",
  "error.folder.parentId": "Choose a Folder or the top level for this Folder.",
  "error.folder.wall": "This Folder keeps its work inside it.",
  "error.folder.wallMove":
    "Not moved: a Folder that keeps its work inside it can’t have its work moved in or out by the assistant. You can still move it yourself.",
} as const satisfies Record<string, string>;
