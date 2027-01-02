import type { AssignmentChange, LibraryGroup } from "../library/types";

/** A Document a Note cites, and the first top-level Block of the Note that cites it (#345). */
export interface CitedDocument {
  documentId: string;
  blockId: string;
}

/** The Documents one Note cites (#345); none once it cites nothing. */
export interface NoteCitations {
  mindId: string;
  cited: CitedDocument[];
}

export interface Mind {
  /** A random UUID generated on this device. */
  id: string;
  /** The title the User typed. May be empty: the Mind is then named by `autoTitle`. */
  title: string;
  /** The Mind's first line of text, cut as a title; empty for a Mind with no text. */
  autoTitle: string;
  /**
   * What the Mind is: a `MindKind` this version knows, or the name of a kind a
   * newer version wrote, which is listed but not opened (see `MindAccess`).
   */
  kind: string;
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
  /**
   * The Folder (an in-app one, a `LibraryGroup`) the Mind belongs to, or null:
   * Not in a Folder. A Mind in a Folder starts each Question with the Folder
   * as its Search scope while the Folder holds a Document, and searches every
   * Document while it holds none, as one in no Folder does (#1359).
   */
  folderId: string | null;
  /**
   * The Note of the newest version of a file an outside agent handed over, when this Note checks
   * an earlier one (#3412): it has no row of its own, and opens from that Note's card.
   */
  supersededBy?: string;
}

/**
 * The kinds of Mind this version opens. Sheets, decks and boards may come later; the
 * assistant's conversations are not Minds (ADR-0017).
 */
export const MIND_KINDS = ["mind"] as const;

export type MindKind = (typeof MIND_KINDS)[number];

/** The kind of every Mind made before kinds existed, and of a new Mind by default. */
export const DEFAULT_MIND_KIND: MindKind = "mind";

/**
 * The newest content schema this version understands: the node types, marks
 * and attributes a Mind's Yjs document may hold. Raise it when a change would
 * make an older version lose or misread content (a new node type or mark, a
 * new attribute); a Mind without a recorded version is version 1.
 *
 * - 1: Notes, Questions, Answers and Citations.
 * - 2: tables (`table`, `tableRow`, `tableHeader` and `tableCell`, whose cells
 *   keep `colspan`, `rowspan`, `colwidth` and `align`). Version 1 content is
 *   version 2 content as it is: nothing is rewritten, and a Mind records 2
 *   once this version writes to it.
 * - 3: footnotes the User writes (`FOOTNOTE_NODE`, with an `id`). Version 2
 *   content is version 3 content as it is: nothing is rewritten, and a Mind
 *   records 3 once this version writes to it.
 * - 4: Proposals waiting for the User (#93): the `proposalInsert` and
 *   `proposalDelete` marks on text, and the `proposal` attribute on Blocks and
 *   on inline nodes (see `PROPOSAL_ATTRIBUTE`). Older content is version 4
 *   content as it is: nothing is rewritten.
 * - 5: a Proposal records the text it changes (#94): `target` on its marks
 *   and its `proposal` attributes (see `ProposalRef`), so it goes out of date
 *   once that text changes. Version 4 Proposals have none and never go out
 *   of date: nothing is rewritten.
 * - 7: charts (`CHART_NODE`, #436): a Block that draws values from a table
 *   or from cited figures, each kept with its Citation. Older content is
 *   version 7 content as it is: nothing is rewritten. A version before 7
 *   opens a Mind with a chart read-only, as its editor would drop the chart.
 * - 8: a Document chip the User writes with "@" (`DOCUMENT_CHIP_NODE`), and
 *   checklists (`taskList` and `taskItem`, whose items keep `checked`). Older
 *   content is version 8 content as it is: nothing is rewritten.
 * - 11: AI text (#95): the `generated` mark on the words the AI wrote, in
 *   code blocks too, and `generatedMarks` on Answers whose words carry it
 *   (see `GENERATED_MARK`). Older content is version 11 content as it is:
 *   nothing is rewritten, and an Answer without `generatedMarks` is the AI's
 *   as a whole, as it always was.
 * - 14: a chart value's scale (#579): `scale` beside `unit` on each value in
 *   a chart's `data`, so a number with no unit or scale isn't drawn among
 *   "$… million". An older version keeps it while it changes a chart's kind,
 *   columns or title, but its Update writes the values again without it.
 *   Older charts are version 14 content as they are: a value with no `scale`
 *   is one whose scale isn't known, and nothing is rewritten.
 * - 15: what a Word import keeps as it is (`WORD_ATOM_NODE`, `WORD_BLOCK_NODE`,
 *   #104) and pictures in the text (`IMAGE_NODE`). Older content is version 15
 *   content as it is: nothing is rewritten.
 * - 16: the rows a cut chart doesn't draw (#503): `cutRows` beside `rows`
 *   in a chart's `data`, which Show as table lists. An older version keeps
 *   them while it changes a chart's kind, columns or title, but its Update
 *   writes the data again without them. Older charts are version 16 content
 *   as they are: one with no `cutRows` lists the rows it draws, and nothing
 *   is rewritten.
 * - 17: comparison tables (#98): `COMPARISON_TABLE_NODE`, `COMPARISON_ROW_NODE`
 *   and `COMPARISON_CELL_NODE`. Older content is version 17 content as it is:
 *   nothing is rewritten.
 * - 18: checks of the User's own sentences (#96): the `claimCheck` mark on a
 *   sentence's text, which holds its result (see `CLAIM_CHECK_MARK`). Older
 *   content is version 18 content as it is: nothing is rewritten.
 * - 19: contradiction watch (#112): "contradiction-watch", a third `action`
 *   of the `claimCheck` mark. An older version reads it as Find support, so
 *   its Check again would check the sentence against the very Documents it
 *   cites. Older content is version 19 content as it is: nothing is rewritten.
 * - 20: someone's tracked changes in an imported Word file, as Proposals
 *   (#108): their requests are `WordChangeRequest`s, which name the change's
 *   author and date. A version before 20 would take them for the
 *   assistant's, and count what accepting one keeps as AI text. Older
 *   content is version 20 content as it is: nothing is rewritten.
 * - 21: a Word file's look (#746): the `wordLook` attribute and the
 *   `wordRun` mark, which an older version's editor would strip. Older
 *   content is version 21 content as it is.
 * - 22: the assistant's own waiting Blocks a revision replaced, kept in
 *   `MIND_REVISIONS_FIELD` so rejecting the revision brings them back. An
 *   older version would reject it and lose them. Older content is version
 *   22 content as it is.
 * - 23: the `wordTab` mark on a Word file's tab characters (#746), which an
 *   older version's editor would strip. Older content is version 23 content
 *   as it is.
 * - 24: paragraph formatting (#912): the `paragraphFormat` attribute
 *   (`ParagraphFormat`), and the `textColor`, `textFont`, `textSize`,
 *   `superscript` and `subscript` marks, which an older version's editor
 *   would strip. A Word file's direct formatting is read into them (the look
 *   keeps what its styles give, `WORD_LOOK_VERSION` 6). Older content is
 *   version 24 content as it is.
 * - 25: a check the User keeps as their own view (#1111): `kept` on the
 *   `claimCheck` mark, and the `unsupported` reason a check gives (#1072),
 *   which an older version's editor would strip, so the sentence would count
 *   and be checked again. Older content is version 25 content as it is.
 * - 26: a check made in the Search scope the User set for the Mind (#1623):
 *   `chosen` in the `claimCheck` mark's `scope`. An older version would read
 *   it as made in the Mind's Folder or in every Document, and say so on its
 *   card. Older content is version 26 content as it is.
 * - 27: a numbered list's scheme, start level and continuation (#1419): the
 *   `numbering`, `startLevel` and `continues` attributes on an ordered list,
 *   which an older version's editor would strip, so it would draw the list as
 *   a "1. a. i." list from level 0 that starts again. Older content is
 *   version 27 content as it is.
 * - 28: a Citation the User keeps on the version it quotes though its
 *   Document changed (#99): `keptOver` on the Citation, which an older
 *   version's editor would strip, so it would ask again to be checked. Older
 *   content is version 28 content as it is.
 * - 29: whether a check found a Passage about the sentence that doesn't back
 *   it (#1608): `found` in the `claimCheck` mark's `unsupported` reason, which
 *   an older version's editor would strip, so its card would say Not found.
 *   Older content is version 29 content as it is.
 * - 30: a comparison table's columns have a `label` of their own, beside
 *   their Question (#1833), and room for their `width` and whether they are
 *   `hidden`. An older version's editor writes the columns back without
 *   these when it changes one, so it opens these Minds read-only. Older
 *   content is version 30 content as it is.
 * - 31: Notes own calculated figure nodes, bounded Analysis run dependencies
 *   and the figures within their sentence's Check (#439, #1932). Older
 *   editors would discard those nodes and check attributes, so they open
 *   these Notes read-only. Existing content needs no conversion.
 * - 32: a Citation has an `id` of its own, given as it is written (an older
 *   one on its Note's first edit), and the Note holds people's "Checked by me"
 *   marks on Citations and figures (`MIND_SIGN_OFFS_FIELD`, #1933). An older
 *   editor would strip the ids and leave the marks on nothing, so it opens
 *   these Notes read-only. Existing content needs no conversion.
 * - 33: a comparison table has a `title` of its own (#1837), its name in the
 *   title line and on its Excel file and sheet. An older version's editor
 *   writes the table back without it when it changes it, so it opens these
 *   Notes read-only. Older content is version 33 content as it is, its table
 *   called "Comparison table" until the User names it.
 * - 34: a comparison cell records a hand edit (`edited`) and the refill pass
 *   allowed to write it (`fillId`, #1836); people's "Checked by me" marks on
 *   cells are records of kind "cell" in `MIND_SIGN_OFFS_FIELD`. An older editor
 *   would strip the attributes, so it opens these Notes read-only. Older
 *   content is version 34 content as it is.
 * - 35: ordered factual and opinion parts inside a sentence's `claimCheck`
 *   mark, the opinions a check left out (`opinionSentences`) and the parts in
 *   the verification record (#2002). Older editors strip the part ranges and
 *   their evidence when saving marked words, so these Notes open read-only
 *   there. Older content is version 35 content as it is.
 * - 36: the individual record cites in a sentence's check (#1709): their raw
 *   text, outcome, resolved Document/version/Location, passage and any
 *   candidates or nearby suggestion. An older editor would drop them, so it
 *   opens these Notes read-only. Existing content needs no conversion.
 * - 37: `readDocuments` on a `claimCheck` mark (#1443): the whole Documents
 *   read to decide an absence sentence, which an older editor would strip,
 *   losing both the card's Locations and the dependency that makes a changed
 *   Document need a re-check. Older content is version 37 content as it is.
 * - 38: a table of contents Block (#1935). An older editor would drop it when
 *   it saves the Note, so it opens these Notes read-only. Existing content is
 *   version 38 content as it is.
 * - 39: a check against a Document the User picked, read whole (#1554):
 *   "check-against-document" and `read` on its mark, recording exactly how
 *   much was read. An older version would treat it as a search and check it
 *   again. Older content is version 39 content as it is.
 * - 40: `currencyClause` on a `claimCheck` mark's `parts` (#2226): the card's
 *   one line naming the Document clause that says which dollar a bare "$" is,
 *   which an older editor would strip, losing the line the card shows. Older
 *   content is version 40 content as it is.
 * - 41: the `picture` Block (#1937), a picture the User pasted or dropped,
 *   kept in the Note's data with its size and alt text. An older editor would
 *   drop it when it saves the Note, so it opens these Notes read-only. Older
 *   content is version 41 content as it is.
 * - 42: a Word file's footnotes and endnotes are the Note's own footnotes
 *   (#746): `FOOTNOTE_NODE` gains `source` and `endnote`, and its text may hold
 *   what the import keeps as is (`WORD_ATOM_NODE`); page breaks are
 *   `PAGE_BREAK_NODE`, in every Note; a column break is an atom of its own
 *   kind. An older version's editor would strip the attributes and the node,
 *   so it opens these Notes read-only. A Note imported before keeps its
 *   read-only notes and breaks until it is opened, when they are converted
 *   from its kept package (`convertWordParts`). What the import keeps as is
 *   gains `hash`, of the file's XML at its place.
 * - 43: a chart's value drawn from a calculated figure keeps the figure, its
 *   formula and every Input with its Citation (`figure` on the value in the
 *   chart's `data`, #2307). An older version's editor reads chart data without
 *   it and writes it back so when it changes the chart, leaving bare numbers,
 *   so it opens these Notes read-only. Older content is version 43 content as
 *   it is: a chart drawn before holds no figure, and its values read as
 *   quoted until Update draws it again from its table.
 * - 44: a confirmed contradiction's correction (#1481): `correction` on a
 *   contradicted part of a `claimCheck` mark (and on its figure or remainder)
 *   holds the exact old words and up to two Document wordings with their
 *   Citations, which an older editor would strip. Older content is version 44
 *   content as it is.
 * - 45: a calculated figure worked out from a workbook's own formulas keeps
 *   `workbook` (#2347): its cell, formula chain, saved value and a what-if's
 *   changed input, with no formula of its own. An older version's reader
 *   refuses a figure with no formula and no Analysis, so it opens these
 *   Notes read-only. Older content is version 45 content as it is.
 * - 46: an Analysis figure's kept value names the rows of the input it was
 *   worked out from (`of` on a value of the Note's Analysis records, #2346):
 *   which rows and columns, and for `figure()` how IncarnaMind worked it out
 *   again. An older version would keep the record again without it, so it
 *   opens these Notes read-only.
 *   Older content is version 46 content as it is: a figure kept before names
 *   no rows.
 * - 47: a Citation of a scanned page marks the words its reading may have
 *   misread (`unsure`) and records the User's own look at the page
 *   (`pageChecked`, #535). An older editor would strip both, so it opens
 *   these Notes read-only. Older content is version 47 content as it is: a
 *   Citation written before holds neither.
 * - 48: an Analysis figure's kept value carries what IncarnaMind made of it
 *   when the Analysis ran (`check` on a value of the Note's Analysis records,
 *   #2378): the number its cells come to, or why it couldn't be worked out
 *   again. An older version would keep the record again without it, so it
 *   opens these Notes read-only.
 *   Older content is version 47 content as it is: a figure kept before carries
 *   no check, and shows as not checked.
 * - 49: a figure can be a number an Analysis's code printed (#2351), kept as a
 *   value of its run's record, and that run can be bash (`language: "bash"`).
 *   An older version's reader refuses a bash run's record and would keep the
 *   Note again without it, so it opens these Notes read-only. Older content is
 *   version 49 content as it is.
 * - 50: comments on text (#328): the `comment` mark on the words a comment is
 *   on, and its thread (author, time, replies, resolved) in the Mind's
 *   `comments` map. An older version would strip the mark, so it opens these
 *   Notes read-only. Older content is version 49 content as it is: a Note
 *   written before has no comments.
 * - 51: each part of a `claimCheck` mark keeps the model and time that judged
 *   it (`providerId`, `modelId`, `checkedAt` on a part, #1667), so checking
 *   one part again leaves the others' as they were. An older version would
 *   write the parts again without them and name the newest model for every
 *   part, so it opens these Notes read-only. Older content is version 51
 *   content as it is: a part with none was judged by its mark's model.
 * - 52: an Analysis's table is one calculated object (#2378): the table Block
 *   carries its binding to the run (`analysisTable`), its caption ends with an
 *   `analysisTable` marker node, and the Note's Analysis records keep the
 *   run's tables and what IncarnaMind made of each column. An older editor
 *   would drop the node and the attribute, so it opens these Notes read-only.
 *   Older content is version 51 content as it is: a table written before is a
 *   typed table, checked as one. A figure check of an Analysis's figure also
 *   records whether the claim judge read its sentence as naming it (`named`);
 *   one without it shows Not checked until the next Check.
 * - 53: a Citation's `quotedWords` may instead record the page the Answer's
 *   quoted words were found running on to past the one it cites
 *   (`{ runsOnTo }`, #2504), as a Location, so its card says where the quote
 *   continues. An older app would mishandle it: its figure reader refuses a
 *   `quotedWords` it can't parse, so a figure's Citation would be lost, and
 *   its Replace, re-check and figure paths would carry the old page onto a
 *   new quote. So it opens these Notes read-only. Older content is version 52
 *   content as it is: a Citation without it says nothing of a next page.
 * - 54: a Citation's `quotedWords` may instead record that words its Answer put
 *   in quotation marks are a cited Document's name, or a part of it
 *   (`{ name }`, #2504), so its card says they aren't a quote from its pages.
 *   An older app's figure reader refuses a `quotedWords` it can't parse, and
 *   its Replace, re-check and figure paths would carry the name onto another
 *   quote, so it opens these Notes read-only. Older content is version 53
 *   content as it is: a Citation without it says nothing of a name.
 * - 55: a `claimCheck` mark carried from an Answer names the Answer it came
 *   from (`fromAnswer`) and the scope that Answer's Question searched (#2313).
 *   An older version would strip the attribute on save, and the carried check
 *   would then be re-run by a Note move or a scope comparison, so it opens
 *   these Notes read-only. Older content is version 54 content as it is: a
 *   mark without it was checked by this Note itself.
 * - 56: a workbook's what-if figure keeps its changed inputs as a list
 *   (`changes`, #2403), where it kept one as `change`. An older version reads
 *   a what-if as the workbook's own figure, so it opens these Notes read-only.
 *   Older content is version 55 content as it is: a figure without it is the
 *   workbook's own, or a what-if of the one input it names.
 * - 57: each sentence's check, each comment and each change the assistant
 *   proposes is kept under a format key of its own, the mark's name, `--` and
 *   eight characters of its id (#2996), so two side by side don't share the
 *   marker that ends one and starts the next. An older version reads them
 *   only under their names, so it opens these Notes read-only and shows their
 *   checks as not checked. Older content is version 56 content as it is: the
 *   core moves these marks to their own keys when it opens the Note, or
 *   restores a Checkpoint of it.
 * - 58: where a figure couldn't be calculated, the text holds a `missingNumber`
 *   mark (#2577). An older editor would drop the node and leave the sentence
 *   without its number, saying nothing, so it opens these Notes read-only.
 *   Older content is version 57 content as it is: it holds no mark.
 * - 59: a Citation whose Passage a check of its sentence found keeps `foundByCheck` (#3019), so its
 *   card says so. An older editor would delete the attribute on save and the Citation would read as
 *   the writer's own, so it opens these Notes read-only. Older content is version 58 content as it
 *   is: a Citation without it is the writer's.
 * - 60: a part of a check keeps `restsOnPassage` and `firstReading` (#3118): a Mark whose line
 *   doesn't settle the sentence alone shows no quote, and a decision model's reading the AI model
 *   hasn't confirmed is never a verdict. An older version would write the part again without them
 *   and show the line as the Mark's quote, so it opens these Notes read-only. Older content is
 *   version 59 content as it is: a part without them shows its quote and was never a first reading.
 * - 61: a part of a check may be its writer's own view, with the Documents' facts for and against
 *   it, and a verdict worked out from the Documents keeps its line of working (#3322). An older
 *   version reads the view as Not found and writes the part again without the working, so it
 *   opens these Notes read-only. Older content is version 60 content as it is.
 * - 62: tabs in a Note (#3414): a top-level `NOTE_TAB_NODE` Block starts a tab and holds its
 *   title; the Blocks after it, up to the next, are that tab. An older editor would drop the Block
 *   when it saves the Note, running its tabs together, so it opens these Notes read-only. Older
 *   content is version 61 content as it is: a Note without the Block is one tab.
 * - 63: a sentence's check by the User's own AI may keep the change it gave (`change`, its
 *   `replace` and `with`) and which of its quotes say otherwise (`otherwise`, #3715). An older
 *   editor writes the sentence's text again without both on any edit there, a word made bold
 *   too, and its card then offers no change and groups no quote, so it opens these Notes
 *   read-only. Older content is version 62 content as it is: a check without them gives no
 *   change and names no roles.
 * - 64: inline code (`code`) may carry `GENERATED_MARK` beside it so AI-written inline code keeps
 *   its own provenance rather than inheriting from neighboring prose (#3839). An older editor's
 *   `code` mark excluded `GENERATED_MARK`, so it opens these Notes read-only. Older content is
 *   version 63 content as it is.
 * - 65: a table's row or cell may carry `PROPOSAL_ATTRIBUTE`, an outside agent's row or column
 *   added or taken out (#3958). One change's rows and cells lie apart, a column's one in each row,
 *   and are not out of date for that. An older editor's table nodes don't keep it, so the row
 *   would read as the User's own and could never be decided; it opens these Notes read-only.
 *   A change's recorded text counts calculated figures (`recordedTarget`), which an older editor
 *   would read as every change out of date. Older content is version 64 content as it is: a
 *   change recorded before reads as it did (`holdsTarget`).
 * - 66: a `claimCheck` mark's `judgedWith` may be a record of what its sentence was judged with,
 *   by kind (`{ framing }`, #3986), where it was only a file's fingerprint: a Note's sentence
 *   records the headings, lead-in lines and table labels that framed it, and its mark stops
 *   showing its verdict once they read otherwise. An older version reads the record as none and
 *   writes the check again without it, after which a heading changed since leaves the mark
 *   standing, so it opens these Notes read-only. Older content is version 65 content as it is: a
 *   mark with no record stands until its next check, and a file's fingerprint alone is still kept
 *   as the plain string.
 * - 67: a `citation` node may carry `verdictDocuments` and a `claimCheck` mark (or one of its
 *   `parts`) may carry `readBeyondEvidence`: the Document ids read when that verdict was written,
 *   so an explanation that rests on an uncited Document is withheld once that Document is walled
 *   or out of reach (#4050). An older version writes a Citation or mark again without those
 *   fields; losing a Part's `readBeyondEvidence` makes the check read as an older one whose
 *   explanation could print in an export after the uncited Document is walled, so it opens these
 *   Notes read-only. Older content is version 66 content as it is: a mark or Citation without
 *   those fields reads as having an unknown read set.
 * - 68: a `table` node may carry `align` (`"center"` or `"right"`) and a `tableRow` node may carry
 *   `height` (canonical 96-DPI px) and `heightRule` (`"exact"` when imported from a Word exact-height
 *   row; omitted for `"atLeast"`, #4045). An older editor's table and row schemas don't know those
 *   attributes and would strip alignment and row heights on write, so it opens these Notes
 *   read-only. Older content is version 67 content as it is: tables without `align` align left and
 *   rows without `height` size automatically.
 * - 69: `claimCheck` marks may carry `agent` (the connected AI program's name, #4303). An older
 *   editor's mark schema doesn't know `agent` and would strip it on write, so it opens these Notes
 *   read-only. Older content is version 68 content as it is: marks without `agent` read as before.
 * - 70: `claimCheck` marks in `not-checked` state may carry located `cant-check` `evidence`
 *   (with `checkReason: "unsure-word" | "no-text" | "picture"` and `unsure`), `reason` values
 *   `"unsure-word"`, `"no-text"` and `"document-removed"`, and JSON-encoded unsure stretches in
 *   `detail` (#4346). An older build's `readCheckBasis` and `readClaimParts` drop those reasons,
 *   clear `evidence` on `not-checked` marks, and strip `unsure` on write, so it opens these Notes
 *   read-only. Older content is version 69 content as it is: `not-checked` marks without `evidence`
 *   and older reasons read as before.
 * - 71: supported `claimCheck` marks may carry `replaced` (confirmed quotes from older dated
 *   Documents set aside by a newer dated Document, paired with the mark's stored `says`
 *   explanation, #4376). A version-70 build's `claimCheck` mark schema and `readCheckBasis` don't
 *   know `replaced` and would strip it on write, so it opens these Notes read-only. Older content
 *   is version 70 content as it is: supported marks without `replaced` show no explanation.
 * - 72: an `orderedList` may carry `customNumbering` (Word level formats and optional ancestor
 *   counters for list labels no built-in scheme writes, #1037). A version-71 editor would strip
 *   `customNumbering` on write and fall back to "1. a. i.", so it opens these Notes read-only.
 *   Older content is version 71 content as it is: lists without `customNumbering` draw their
 *   built-in scheme as before.
 * - 73: a `claimCheck` mark on a sentence with raised or lowered digits keeps the words its check
 *   was asked (`raised`, #5040): 10² is "102" in its `text`. A version-72 editor would strip it on
 *   write, and would show a result given for 102 on 10², so it opens these Notes read-only. Older
 *   content is version 72 content as it is: a mark without it was asked about the plain digits, so
 *   on such a sentence it asks for a new check.
 * - 74: a `blockquote` a mail program made may carry `mail` (#5028): the mail quoted below the
 *   User's own text, which their check leaves out and names. A version-73 editor would strip it on
 *   write, and the quote would be checked as the User's words, so it opens these Notes read-only.
 *   Older content is version 73 content as it is: a quote without it is the User's.
 * - 75: a check's `sums` may be of any figure others in its table come to: `of` says how it is
 *   worked out, `words` that it is an amount in words, `meant` that the User's own AI said it is
 *   meant to be that (#5150). A version-74 editor would strip these on write and say of a line's
 *   total that the rows above add to it, so it opens these Notes read-only. Older content is
 *   version 74 content as it is: a sum without them is of the rows above a total.
 * - 76: a single table cell may carry a Word tracked change (`word:` `PROPOSAL_ATTRIBUTE`) without
 *   being a column-wide change (#5192). A version-75 editor would read that cell's Proposal as a
 *   full-column change and mark it out of date or delete neighbouring cells, so it opens these
 *   Notes read-only. Older content is version 75 content as it is.
 * - 77: unchanged User words carried inside a waiting Proposal may carry `KEPT_USER_MARK` (no
 *   attributes) so Accept restores them as User text while Reject removes them and local typing
 *   beside them stays the User's. A version-76 editor does not know the mark and would strip it on
 *   write or leave carried words marked as AI text on Accept, so it opens these Notes read-only.
 *   Older content is version 76 content as it is: Notes without the mark behave as before.
 */
export const CONTENT_SCHEMA_VERSION = 77;

/**
 * The key, in the Mind's settings map (`MIND_SETTINGS_FIELD`), of the content
 * schema version the Mind was last written with. The core records it on every
 * write; it is never lowered.
 */
export const CONTENT_SCHEMA_VERSION_KEY = "schemaVersion";

/**
 * How a Mind opens:
 * - "edit": as usual.
 * - "read-only": a newer version wrote its content (`CONTENT_SCHEMA_VERSION`).
 *   The editor's Yjs binding deletes node types, marks and attributes its
 *   schema doesn't know, so the Mind is shown but never written to, by the
 *   editor or the core, until IncarnaMind is updated.
 * - "update-required": its kind is one this version doesn't know. It is not
 *   shown in the editor, only a prompt to update.
 */
export type MindAccess = "edit" | "read-only" | "update-required";

/** A place in a Mind that a reference points to: a Block. Sheets, decks and boards add their own. */
export interface BlockAnchor {
  kind: "block";
  /** The Block's stable UUID (`BLOCK_ID_ATTRIBUTE`), never its position. */
  blockId: string;
}

/** A place in a conversation that a reference points to: one of its messages, a Question or an Answer. */
export interface MessageAnchor {
  kind: "message";
  messageId: string;
}

/**
 * One reference from one artifact to another (ADR-0003, ADR-0017): a Block's
 * origin, or the link back from a Note to the Answer in the conversation it
 * came from. A Mind's anchor is a Block, a conversation's a message.
 */
export type ArtifactReference =
  | { artifactKind: "mind"; artifactId: string; anchor: BlockAnchor }
  | { artifactKind: "conversation"; artifactId: string; anchor: MessageAnchor };

/**
 * Where a reference leads now (`CoreApi.resolveReference`): to its artifact, there to
 * open (a Mind's Block isn't looked for: it may have been removed since); to one in
 * Recently deleted, which restoring brings back; or nowhere, when it was deleted
 * permanently, or its message is gone, or it was never on this computer. `name` is the
 * artifact's name, "" when it has none (the UI says "Untitled" or "New chat").
 */
export type ReferenceTarget =
  | { status: "available"; reference: ArtifactReference; name: string }
  | { status: "deleted"; reference: ArtifactReference; name: string; deletedAt: string }
  | { status: "gone"; reference: ArtifactReference };

/**
 * What to move into a Folder, or out of every Folder (`folderId` null: Not
 * in a Folder): Minds, Documents and conversations, any number of each, in one go.
 */
export interface FolderMoveInput {
  mindIds?: string[];
  documentIds?: string[];
  conversationIds?: string[];
  folderId: string | null;
  /**
   * The Folder wall the assistant moves for, given by its commands (null: outside every wall). The
   * walls are judged again here, at the move, so a Folder that gained a wall since the command was
   * checked takes nothing; left out, the User moves anywhere (#2250).
   */
  wall?: string | null;
}

/** One thing a move moved, and the Folder it was in before (null: none), so the move can be undone. */
export interface MovedItem {
  id: string;
  from: string | null;
}

/** A Document a move moved, with its place before and after, for `restoreAssignment`. */
export interface MovedDocument extends MovedItem {
  change: AssignmentChange;
}

/**
 * What a move did: each Mind, Document and conversation it moved, with where it
 * was. Those already in the Folder are listed too, with the Folder as `from`.
 * Undoing moves each Mind and conversation back to its `from`, and puts back
 * each Document's `change`.
 */
export interface FolderMove {
  folderId: string | null;
  minds: MovedItem[];
  documents: MovedDocument[];
  conversations: MovedItem[];
}

/**
 * A Folder bound to a folder on disk (ADR-0030), and each Document filed in it then with its place
 * before and after, for `unbindFolder`.
 */
export interface BoundFolderChange {
  folder: LibraryGroup;
  filed: AssignmentChange[];
}

/**
 * A Folder taken off its folder on disk (`unbindFolder`, #3613), for `rebindFolder` to put back:
 * the folder it was bound to (null: none), and whether it went because it held nothing else.
 */
export interface UnboundFolder {
  groupId: string;
  boundFolderId: string | null;
  removed: boolean;
  /** Its folder's Documents a Folder bound further up took then, which putting it back takes back. */
  refiled: AssignmentChange[];
}

/**
 * A Folder bound to a Linked folder that a link around it merged (#3613): it is bound to the same
 * folder inside the new one now, and, at the top level before, inside the new one's Folder.
 * `parentId` is where it was, for Undo.
 */
export interface MergedFolder {
  path: string;
  groupId: string;
  parentId: string | null;
}

/**
 * The name of the Y.XmlFragment that holds a Mind's Blocks in its Yjs document
 * (ADR-0003). The editor binds to it, and the core reads it.
 */
export const MIND_CONTENT_FIELD = "blocks";

/**
 * The name of the Y.Map that holds a Mind's own choices in its Yjs document,
 * beside its Blocks, so they go wherever the Mind goes: the model its next
 * Questions are asked with (see `src/shared/mindModel.ts`). A Mind written
 * before has none, and uses the defaults.
 */
export const MIND_SETTINGS_FIELD = "settings";

export const MIND_FIGURE_RUNS_FIELD = "figureRuns";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that holds the User's own "Checked by me"
 * marks (#1933), by record id: what a person checked, apart from the app's check, so the
 * marks go and sync with the Note. See src/shared/signOffs.ts.
 */
export const MIND_SIGN_OFFS_FIELD = "signOffs";

/**
 * The name of the mark on the words a comment is on (#328): its `id` is the comment's,
 * which names a record in the Mind's `comments` map. The mark goes with the words through
 * edits, moves and sync; the record holds the thread.
 */
export const COMMENT_MARK = "comment";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that holds its comments (#328), by
 * comment id: the words they are on carry the `comment` mark with that id. A comment is
 * stored here, not in the mark, so it stays when its text is deleted, as "Text removed".
 */
export const MIND_COMMENTS_FIELD = "comments";

/** Where a comment came from in a Word file (#328): its `w:id`, and its last paragraph's `w14:paraId`. */
export interface WordCommentMark {
  /** `w:id`, which its range's `w:commentRangeStart`, `w:commentRangeEnd` and `w:commentReference` share. */
  id: number;
  /** Its last paragraph's `w14:paraId`, which `commentsExtended.xml` names; null when the file has none, so replies can't be linked. */
  paraId: string | null;
}

/** One message of a comment's thread (#328): the comment itself, or a reply. */
export interface CommentMessage {
  id: string;
  /**
   * Its author's name as it was written: a Word file's author, "IncarnaMind" for the
   * assistant, or null for the User, shown as their Settings name (or "Me").
   */
  author: string | null;
  /** When it was written (ISO 8601, UTC). */
  createdAt: string;
  text: string;
  /** Its place in the Word file it was imported from; applied to the export as it goes out. */
  word?: WordCommentMark;
}

/** A comment on a Mind's text (#328), as the Mind stores it: its thread, and whether it's resolved. */
export interface MindComment extends CommentMessage {
  /** When the User resolved it (ISO 8601, UTC); null while it's open. */
  resolvedAt: string | null;
  /** Replies to it, in the order they were written, or imported. */
  replies: CommentMessage[];
}

/** What a person checked (#1933): a Citation by its own id, a figure by its id, a comparison cell. */
export interface SignOffTarget {
  kind: "citation" | "figure" | "cell";
  id: string;
}

/** A person's own "Checked by me" on an item (#1933), as it shows now: never a check result. */
export interface SignOffNow {
  /** Changed: what they checked changed since, so it no longer counts as checked. */
  state: "checked" | "changed";
  /** When they checked it (ISO 8601, UTC). */
  at: string;
  /** Their name as it was when they checked it. */
  name: string | null;
  /** The User's own, not another person's. */
  mine: boolean;
  /** What the mark was made on: for a figure an edit gave a new id, its id before. */
  target: SignOffTarget;
}

/**
 * The name of the Y.Map, beside a Mind's Blocks, that says where Blocks came
 * from: by Block id, a `BlockOrigin`. A Note added from an Answer in the
 * assistant (#201) keeps its link back to that Answer here, not in the Block's
 * attributes, which an older version's editor would strip. A Block deleted
 * since leaves its entry unused. See src/shared/blockOrigins.ts.
 */
export const MIND_ORIGINS_FIELD = "origins";

/** Where a Block came from: a Note added from an Answer links back to it. */
export interface BlockOrigin {
  /** The Answer, in its conversation (`messageReference`). */
  from: ArtifactReference;
  /** The Question it answered, as asked: shown with the link, even once the conversation is gone. */
  question: string;
}

/** The attribute every Block keeps its UUID in, in the Mind's Yjs document. */
export const BLOCK_ID_ATTRIBUTE = "id";

/**
 * Proposals (CONTEXT.md): changes the AI made to a Mind that wait for the
 * User to accept or reject them, stored in the Mind's Yjs document so they
 * survive sync and reload (see `src/shared/proposals.ts`, which reads and
 * resolves them). Each Proposal is one change in one place, and carries
 * `ProposalRef`:
 *
 * - words it adds are text under the `proposalInsert` mark, and words it
 *   removes stay, under the `proposalDelete` mark, until it is resolved;
 * - a whole Block it adds or removes, and an inline node (a Citation, a
 *   formula, a line break) it adds or removes, has the `proposal` attribute,
 *   a `ProposalAttribute` (the editor's binding keeps no marks on nodes).
 *
 * Until it is accepted a Proposal isn't part of the Mind: what reads the
 * Mind's text (Question context, exports, copying, the word count) leaves its
 * new words out and keeps the words it would remove. It is out of date once
 * the text it changes has changed (`target`): the words it removes were
 * edited, partly deleted, or had words typed between them, or the Block it
 * removes was edited. One out of date can't be accepted, only rejected or
 * made again (regenerated) from the text as it is now.
 */
export const PROPOSAL_INSERT_MARK = "proposalInsert";

export const PROPOSAL_DELETE_MARK = "proposalDelete";

export const PROPOSAL_ATTRIBUTE = "proposal";

/**
 * AI text (CONTEXT.md): the words the AI wrote into a Mind that the User
 * hasn't made their own, under this mark, with no attributes. Answers,
 * Answers added to a note, inline code the AI wrote (#3839), the words a
 * Proposal adds (kept once it is accepted) and accepted suggestions carry it;
 * Citations, formulas and charts can't. It isn't inclusive, and what the User
 * types is never under it, even inside AI text; "Mark as mine" takes it off. An
 * Answer carries it only when `AnswerAttributes.generatedMarks` says so: an
 * older Answer is AI text as a whole. Readers and exports treat it as no mark.
 */
export const GENERATED_MARK = "generated";

/**
 * Unchanged User words carried inside a waiting Proposal, with no attributes. It has no look,
 * isn't inclusive (so User typing beside or inside it never inherits it), is cleared on Accept so
 * the words stay the User's, and is removed with the Proposal on Reject. Copies, exports, snapshots
 * sent to an AI, and Check ignore it.
 */
export const KEPT_USER_MARK = "keptUser";

/**
 * A check of a sentence the User wrote (#96): Check against Documents puts
 * this mark on the sentence's text, with the result as its
 * attributes (`ClaimCheckAttributes`). It isn't inclusive, so words typed
 * after the sentence aren't under it. Whether it still holds is worked out
 * from what it records (`claimCheckShown` in src/shared/claimChecks.ts).
 * Readers and exports treat it as no mark.
 */
export const CLAIM_CHECK_MARK = "claimCheck";

/** Which Proposal a mark or attribute belongs to. */
export interface ProposalRef {
  /** The Proposal's random UUID: what is accepted or rejected on its own. */
  id: string;
  /**
   * What asked for it: one Edit with AI, one Regenerate of an Answer the User
   * edited, or (later) one reply of the assistant. Its Proposals are accepted
   * or rejected together from there, and `MIND_PROPOSAL_REQUESTS_FIELD` says
   * which model made them.
   */
  request: string;
  /**
   * A hash of the text it changes as it was when it was made (`targetHash` in
   * src/shared/proposals.ts): its removed words, an inline node as U+FFFC, or
   * the whole Block it removes; the hash of "" for one that only adds. Every
   * part of the Proposal carries it. Absent on Proposals made before version 5,
   * which are never out of date.
   */
  target?: string;
}

/** The `proposal` attribute of a Block or an inline node: it adds it, or removes it. */
export interface ProposalAttribute extends ProposalRef {
  kind: "insert" | "delete";
  /**
   * The Proposals of a top-level Block's change that was made from them, such as a chart drawn
   * again from its table's change (#3958). Accepting or rejecting it decides them too; rejecting
   * one of them rejects it, and accepting the last of them that waits accepts it. Inside a Block,
   * such as a stale Citation's removal following the rewrite of its sentence, they and it are one
   * change, out of date together (#4392).
   */
  follows?: string[];
}

/**
 * The name of the Y.Map, beside a Mind's Blocks, that says what made each
 * request's Proposals (`ProposalRequest`, by `ProposalRef.request`): kept
 * once written, so accepting a Proposal on any device can say which model
 * wrote it.
 */
export const MIND_PROPOSAL_REQUESTS_FIELD = "proposalRequests";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that keeps the top-level
 * Blocks each revision of the assistant's own waiting changes replaced, and
 * the id of the Block before them, by the revising request: rejecting all of
 * that request, or writing its Answer again, puts them back as they were
 * (`restoreRevised`); accepting any of it lets them go.
 */
export const MIND_REVISIONS_FIELD = "revisions";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that keeps by request the origin
 * (`MIND_ORIGINS_FIELD`) each Block had before that request's change gave it its own: a change
 * written over Blocks keeps their ids, so rejecting it in a Block puts that origin back
 * (`restoreOrigins`). Entries are kept for good: History can bring back a version from
 * before any decision. An older version leaves it as it is and keeps the new origin (ADR-0003).
 */
export const MIND_REPLACED_ORIGINS_FIELD = "replacedOrigins";

/**
 * The name of the Y.Map, beside a Mind's Blocks, that keeps by request the origin its change gave
 * Blocks (`setOriginsOf`), so an Undo of several requests at once walks a Block back to the origin
 * it had before all of them, whatever order they stand in (#4612).
 */
export const MIND_GIVEN_ORIGINS_FIELD = "givenOrigins";

/**
 * What a change the assistant made in a Mind was (#880, #1559): text changed
 * ("make it longer") or written ("write a summary page"); such a change applies
 * at once, with Undo. Absent: one that waits for the User, such as a revision
 * of the assistant's own changes still waiting.
 */
export type RequestedChange = "edit" | "write";

/**
 * Changes an outside agent proposed over MCP on its own (#352, ADR-0026 decision 4a): the
 * agent's name as the User named its pairing, and the pairing. No model is named: IncarnaMind
 * can't tell which one the agent used.
 */
export interface OutsideAgentRequest {
  source: "outside-agent";
  agent: string;
  pairingId: string;
  /** Model id reported by the program when proposing, if known (#4303). */
  modelId?: string;
  /** ISO 8601, UTC. */
  createdAt: string;
  /**
   * The User asked for it at the foot of the Note it changes (#3627): it applies at once, with
   * Undo, as an edit asked of the assistant does. Absent: it waits for the User.
   */
  requested?: "edit";
  /** What the User typed there, which says whether they asked for a translation. */
  instruction?: string;
  /** Held for the User because the change would rewrite most of their own text (#3839). */
  held?: true;
  /**
   * An Update the sentence that rewrote the words the program named past the app's own sentence:
   * it waits for the User, wherever it was asked (#4637).
   */
  pastSentence?: true;
  /** Temporary staging for an immediate open-editor accept; rolled back on reload if left behind by a crash (#3839). */
  staging?: true;
  /** Proposed in response to "Ask your AI to fix" from a check result (#4048). */
  fixAsk?: true;
}

/**
 * The name of the Y.Map, beside a Mind's Blocks, that says which outside agent wrote the Mind
 * whole (#3306), as an `OutsideAgentRequest` under "agent". Absent for a Mind the User or
 * IncarnaMind made. See src/shared/noteWriter.ts.
 */
export const MIND_WRITER_FIELD = "writer";

/** The start of the id of someone's tracked change imported from a Word file (`WordChangeRequest`). */
export const WORD_CHANGE_ID = "word:";

/**
 * Someone's tracked change in a Word file, imported as a Proposal (#108):
 * who made it and when, as the file says. Its Proposal's id is "word:" and
 * the place of the change's element in the main part ("word:w:del#4"), the
 * same each time the file is read, so export finds it in the file again.
 */
export interface WordChangeRequest {
  source: "word-change";
  /** The author the file names; null when it names none. */
  author: string | null;
  /** When it was made, ISO 8601; null when the file doesn't say. */
  date: string | null;
}

/** The model that made a request's Proposals, and when. */
export interface ProposalMaker {
  providerId: string;
  modelId: string;
  /** ISO 8601, UTC. */
  createdAt: string;
}

/**
 * Why a Checkpoint (CONTEXT.md) was saved: just before an AI change
 * (accepting changes, Regenerate, Enhance, a comparison table going in,
 * accepting someone else's changes from a Word file), just before restoring
 * another one, as the Note was sent as Word or PDF ("export", #1933), or once
 * the Mind had been left alone for `CHECKPOINT_IDLE_MS` ("idle"). Only idle
 * ones the User hasn't named thin out as they age (all for a day, then one an
 * hour for a week, one a day for 90 days, then one a week); the others are
 * kept for good.
 */
export const CHECKPOINT_REASONS = [
  "accept",
  "regenerate",
  "enhance",
  "compare",
  "others",
  "restore",
  "export",
  "idle",
] as const;

export type CheckpointReason = (typeof CHECKPOINT_REASONS)[number];

/** How long a Mind goes unchanged before an idle Checkpoint is saved. */
export const CHECKPOINT_IDLE_MS = 5 * 60_000;

/** A saved copy of a Mind (CONTEXT.md, Checkpoint). Its content stays in the core. */
export interface Checkpoint {
  id: string;
  mindId: string;
  reason: CheckpointReason;
  /** When it was saved (ISO 8601, UTC). */
  createdAt: string;
  /** The name the User gave it ("Filed draft"); null for none. */
  name: string | null;
  /** For one saved as the Note was sent ("export"): the file's name, "Credit paper.docx". */
  file: string | null;
}

/** A Checkpoint just named, and the name it had until then, which Undo gives back. */
export interface RenamedCheckpoint {
  checkpoint: Checkpoint;
  was: string | null;
}

/** A Mind's Checkpoints, as History lists them. */
export interface CheckpointList {
  /** Newest first. */
  checkpoints: Checkpoint[];
  /** The Checkpoint that holds the Mind exactly as it is now, if one does: only the newest can. */
  current: string | null;
}

/** Two versions of a Mind to compare: a Checkpoint, and another one or (`to` null) the Mind now. */
export interface CompareCheckpointsInput {
  mindId: string;
  from: string;
  to: string | null;
}

/** Whether a part of a version is in both, only in the earlier one, or only in the later one. */
export type ComparedChange = "same" | "removed" | "added";
