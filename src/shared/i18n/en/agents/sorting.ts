export const messages = {
  "agents.sorting.invalid":
    "The Documents or choices have changed. List the waiting Documents again and use their current Folders and Tags.",
  "agents.sorting.invalidItem":
    "Proposal for Document {id} had an invalid or outdated {field}. List the waiting Documents again and use their current ids, versions, Folders and Tags.",
  "agents.sorting.left.one":
    "The last of your {total} Suggestions wasn’t taken, to keep this call short: send it again in another call.",
  "agents.sorting.left.other":
    "The last {count} of your {total} Suggestions weren’t taken, to keep this call short: send them again in another call.",
  "agents.sorting.moreTags.one":
    "1 more Document still waits for Tags before organizing is complete. Call list_sorting again, then send only documentId, version, and tagIds in propose_sorting—never folderId or newFolder (skip it if no listed Tag fits).",
  "agents.sorting.moreTags.other":
    "{count} more Documents still wait for Tags before organizing is complete. Call list_sorting again for the next batch, then send only documentId, version, and tagIds in propose_sorting for Documents matching a listed Tag—never folderId or newFolder.",
  "agents.sorting.moreWaiting.one":
    "1 more Document still waits to be organized. Call list_sorting again for the next batch; reuse a listed Folder by folderId where it fits, or name a new Folder if none does.",
  "agents.sorting.moreWaiting.other":
    "{count} more Documents still wait to be organized. Call list_sorting again for the next batch; reuse listed Folders by folderId where they fit, or name a new Folder if 3 or more share an area that fits none.",
  "agents.sorting.moreWaitingWithTags.one":
    "1 more Document still waits to be organized (plus {tags} that will follow for Tags). Call list_sorting again for the next batch; reuse a listed Folder by folderId where it fits, or name a new Folder if none does.",
  "agents.sorting.moreWaitingWithTags.other":
    "{count} more Documents still wait to be organized (plus {tags} that will follow for Tags). Call list_sorting again for the next batch; reuse listed Folders by folderId where they fit, or name a new Folder if 3 or more share an area that fits none.",
  "agents.sorting.shareTags": "Allow sharing Tag names",
  "agents.sorting.tagConsent": "Share these Documents’ Tag names with the model {agent} uses?",
  "agents.sorting.tagsOnlyNote":
    "These Documents already have suggested Folders and need Tags only. In propose_sorting, send only documentId, version, and tagIds for Documents matching a listed Tag—do not send folderId or newFolder.",
} as const satisfies Record<string, string>;
