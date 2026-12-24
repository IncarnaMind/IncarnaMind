export const messages = {
  "linkedFolders.downloadOnlineOnly.one": "Download and read 1 online-only file",
  "linkedFolders.downloadOnlineOnly.other": "Download and read {count} online-only files",
  "linkedFolders.emptied.confirm": "It’s really empty",
  "linkedFolders.emptied.notice": "“{folder}” has nothing in it now. Is its drive connected?",
  "linkedFolders.locate.pickButton": "Choose",
  "linkedFolders.locate.pickTitle": "Locate “{name}”",
  "linkedFolders.locateAction": "Locate folder…",
  "linkedFolders.locateAction.confirm": "Locate folder",
  "linkedFolders.more": "More actions for {name}",
  "linkedFolders.noAccess.notice": "IncarnaMind isn’t allowed to read “{folder}”.",
  "linkedFolders.nothingToRead.notice":
    "No files IncarnaMind can read in “{folder}” yet. New ones are read as they arrive.",
  "linkedFolders.pause": "Pause reading",
  "linkedFolders.pick.button": "Link folder",
  "linkedFolders.pick.title": "Choose a folder to link",
  "linkedFolders.preview.already": "“{name}” is already linked, so its files are in IncarnaMind.",
  "linkedFolders.preview.becomesFolder":
    "Your files stay where they are, and new ones join as they arrive. A file changes only when you edit it or accept a change from your AI, and you can put it back.",
  "linkedFolders.preview.cancel": "Cancel",
  "linkedFolders.preview.close": "Close",
  "linkedFolders.preview.confirm": "Link folder",
  "linkedFolders.preview.counting": "Counting the files in it…",
  "linkedFolders.preview.failed": "Couldn’t look in this folder: {message}",
  "linkedFolders.preview.files.one": "1 supported file, {size}",
  "linkedFolders.preview.files.other": "{count} supported files, {size}",
  "linkedFolders.preview.inside":
    "This folder is inside the Linked folder “{name}”, so its files are already in IncarnaMind.",
  "linkedFolders.preview.merge.one":
    "“{names}”, already linked, merges into this folder and keeps its Tags and Citations.",
  "linkedFolders.preview.merge.other":
    "{names}, already linked, merge into this folder and keep their Tags and Citations.",
  "linkedFolders.preview.moved": "Its Citations, highlights and notes stay with its files.",
  "linkedFolders.preview.moved.title": "This is your Linked folder “{name}”",
  "linkedFolders.preview.noFiles": "No supported files yet. Files added later are read.",
  "linkedFolders.preview.onlineOnly.one": "1 online-only file is skipped for now.",
  "linkedFolders.preview.onlineOnly.other": "{count} online-only files are skipped for now.",
  "linkedFolders.preview.time": "{time} to read",
  "linkedFolders.preview.title": "Link this folder?",
  "linkedFolders.preview.titleLinked": "Already in IncarnaMind",
  "linkedFolders.resume": "Resume reading",
  "linkedFolders.reveal.unavailableReason": "The folder can’t be reached right now.",
  "linkedFolders.state.checking": "Checking…",
  "linkedFolders.state.checking.full": "Checking the folder for changes…",
  "linkedFolders.state.downloading": "Downloading…",
  "linkedFolders.state.downloading.full.one": "Downloading 1 online-only file to read it",
  "linkedFolders.state.downloading.full.other":
    "Downloading {count} online-only files to read them",
  "linkedFolders.state.empty": "Nothing to read yet",
  "linkedFolders.state.empty.compact": "Nothing yet",
  "linkedFolders.state.empty.full": "Nothing to read yet: IncarnaMind reads {formats} files.",
  "linkedFolders.state.indexing": "Reading {indexed} of {files} files",
  "linkedFolders.state.indexing.compact": "{indexed} of {files}",
  "linkedFolders.state.indexing.full": "Reading {indexed} of {files} files, newest first",
  "linkedFolders.state.noAccess": "No access",
  "linkedFolders.state.noAccess.full": "IncarnaMind isn’t allowed to read this folder.",
  "linkedFolders.state.onlineOnly": "{count} online-only",
  "linkedFolders.state.onlineOnly.full.one":
    "1 online-only file isn’t downloaded, so it isn’t read",
  "linkedFolders.state.onlineOnly.full.other":
    "{count} online-only files aren’t downloaded, so they aren’t read",
  "linkedFolders.state.paused": "Paused",
  "linkedFolders.state.paused.full": "Reading is paused",
  "linkedFolders.state.paused.progress": "Reading is paused: {indexed} of {files} files read",
  "linkedFolders.state.unavailable": "Unavailable",
  "linkedFolders.state.unavailable.full":
    "Can’t reach this folder. Its saved text is still searched. If it moved, use Locate folder…",
  "linkedFolders.unlink.body":
    "Your files aren’t touched. IncarnaMind forgets what it read. Highlights and check results are kept for 30 days, in case you link it again.",
  "linkedFolders.unlink.cancel": "Cancel",
  "linkedFolders.unlink.citations": "What your Citations quote stays, so they stay checkable.",
  "linkedFolders.unlink.confirm": "Unlink",
  "linkedFolders.unlink.notes": "Its notes stay in the Folder “{folder}”.",
  "linkedFolders.unlink.title": "Unlink “{name}”?",
  "linkedFolders.unlinkAction": "Unlink…",
  "linkedFolders.unreadableFolders.cantRead.one":
    "IncarnaMind couldn’t read “{folder}” in this folder.",
  "linkedFolders.unreadableFolders.cantRead.other":
    "IncarnaMind couldn’t read {count} folders in this folder, “{folder}” among them.",
  "linkedFolders.unreadableFolders.one":
    "IncarnaMind isn’t allowed to read “{folder}” in this folder.",
  "linkedFolders.unreadableFolders.other":
    "IncarnaMind isn’t allowed to read {count} folders in this folder, “{folder}” among them.",
} as const satisfies Record<string, string>;
