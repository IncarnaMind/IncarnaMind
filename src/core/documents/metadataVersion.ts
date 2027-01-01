/**
 * The version of the metadata read: what a Document's creation date is
 * worked out from (see ./creationDate). A Document whose metadata was read
 * by an older version, or not at all (`metadata_version` 0, as every
 * Document from before migration 24 is), has it read again by a metadata
 * job, in the background, without being processed or embedded again. When
 * only the metadata read changes, bump this, not `PROCESSING_VERSION`.
 * 1: #53 (creation dates). 2: #213 (titles). 3: #286 (reference records).
 * 4: #706 (reference records from a PDF's first page). 5: #2458 (the file's
 * own dates and author, which a check of a sentence about the file cites). 6: #5152 (the address a
 * page saved as a file names, so only an .html file is read for it). 7: #5198 (whether a .docx may
 * hide text: only one that may is processed again). 8: #5198 (re-check .docx files that may hide
 * text so hidden runs in equations are left out too).
 */
export const METADATA_VERSION = 8;

/** What a Document of any kind but html and docx was last read for. */
export const METADATA_CURRENT_SINCE = 5;
export const HTML_METADATA_CURRENT_SINCE = 6;
