import { UUID_V4_SQL } from "./helpers";
import type { Migration } from "./types";

export const migration: Migration = {
  version: 140,
  description:
    "Kind Tags are kept as their kind and shown in the interface's language, and an uncertain Tag waits in Suggestions (#2339)",
  sql: `
      -- kind: what a Document is ('contract', 'report', … src/core/tags/kinds.ts), for a kind's
      -- one Tag; NULL for every other Tag. A kind Tag's empty name or description shows the kind's
      -- in the interface's language; one the User renamed or rewrote keeps theirs.
      ALTER TABLE tags ADD COLUMN kind TEXT;
      ALTER TABLE organize_review_tags ADD COLUMN kind TEXT;
      -- took_over: its Confirm made a Tag of the User's own, named as the kind, that kind's Tag;
      -- the Confirm's Undo gives it back as it was.
      ALTER TABLE organize_review_tags ADD COLUMN took_over INTEGER NOT NULL DEFAULT 0;

      -- The names a Tag of each kind went by, as the preset Tags and tagging named them.
      CREATE TEMP TABLE kind_names (name TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL);
      INSERT INTO kind_names (name, kind) VALUES
        ('contract', 'contract'), ('contracts', 'contract'), ('agreement', 'contract'),
        ('agreements', 'contract'), ('合同', 'contract'), ('协议', 'contract'),
        ('invoice', 'invoice'), ('invoices', 'invoice'), ('receipt', 'invoice'),
        ('receipts', 'invoice'), ('bill', 'invoice'), ('bills', 'invoice'), ('发票', 'invoice'),
        ('收据', 'invoice'), ('账单', 'invoice'),
        ('statement', 'statement'), ('statements', 'statement'), ('bank statement', 'statement'),
        ('account statement', 'statement'), ('对账单', 'statement'),
        ('report', 'report'), ('reports', 'report'), ('报告', 'report'),
        ('financial statements', 'report'), ('报表', 'report'), ('财务报表', 'report'),
        ('paper', 'paper'), ('papers', 'paper'), ('research paper', 'paper'),
        ('research papers', 'paper'), ('论文', 'paper'), ('学术论文', 'paper'),
        ('book', 'book'), ('books', 'book'), ('书籍', 'book'), ('书', 'book'), ('图书', 'book'),
        ('slides', 'slides'), ('slide', 'slides'), ('slide deck', 'slides'),
        ('presentation', 'slides'), ('presentations', 'slides'), ('幻灯片', 'slides'),
        ('演示文稿', 'slides'),
        ('meeting notes', 'meeting-notes'), ('meeting minutes', 'meeting-notes'),
        ('minutes', 'meeting-notes'), ('会议记录', 'meeting-notes'), ('会议纪要', 'meeting-notes'),
        ('纪要', 'meeting-notes'),
        ('letter', 'letter'), ('letters', 'letter'), ('信函', 'letter'), ('信件', 'letter');

      -- A preset Tag of a kind becomes that kind while its name and description are still the
      -- seeded ones, in either language, deleted ones too so they come back as it; they give way
      -- to the kind's words in the interface's language. One the User renamed or rewrote, also
      -- from before made_by_user was kept for presets, stays an ordinary Tag of theirs, and so
      -- does the Notes preset.
      CREATE TEMP TABLE preset_words (kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL);
      INSERT INTO preset_words (kind, name, description) VALUES
        ('paper', 'Paper', 'A research or academic paper, such as a journal article, conference paper, preprint or thesis.'),
        ('paper', '论文', '研究或学术论文，例如期刊文章、会议论文、预印本或学位论文。'),
        ('report', 'Report', 'A report of findings, analysis or progress, such as a business, technical, financial or government report.'),
        ('report', '报告', '呈现调查结果、分析或进展的报告，例如商业、技术、财务或政府报告。'),
        ('book', 'Book', 'A book or a chapter of one, including e-books, textbooks and long manuals.'),
        ('book', '书籍', '一本书或其中的章节，包括电子书、教科书和篇幅较长的手册。'),
        ('contract', 'Contract', 'A legal agreement between parties, such as a contract, terms of service, lease or NDA.'),
        ('contract', '合同', '双方或多方之间的法律协议，例如合同、服务条款、租约或保密协议。'),
        ('invoice', 'Invoice', 'A bill or receipt that asks for or confirms payment for goods or services supplied, with items, amounts and dates. Not a quote, an estimate, a price list, an order, a registration, or a donation or gift receipt, for which nothing is supplied.'),
        ('invoice', '发票', '就已提供的商品或服务要求或确认付款的账单或收据，列有项目、金额和日期。报价单、估价、价目表、订单、报名表，以及没有提供商品或服务的捐赠或赠与收据，都不算。'),
        ('slides', 'Slides', 'A presentation deck saved as a document, with a title and a few short points on each slide.'),
        ('slides', '幻灯片', '保存为文档的演示文稿，每页有一个标题和几条简短要点。');
      UPDATE tags SET kind = preset, name = '', description = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE preset IN ('contract', 'invoice', 'report', 'paper', 'book', 'slides')
          AND EXISTS (SELECT 1 FROM preset_words w WHERE w.kind = tags.preset AND w.name = tags.name)
          AND EXISTS (
            SELECT 1 FROM preset_words w
            WHERE w.kind = tags.preset AND w.description = tags.description);
      DROP TABLE preset_words;

      -- The User's own Tag under a kind's name, by the same names as tagging's, is that kind's Tag
      -- where it has none yet, keeping their words: the oldest, before any Tag tagging made.
      CREATE TEMP TABLE kind_own (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, place INTEGER NOT NULL);
      INSERT INTO kind_own (id, kind, place)
        SELECT t.id, o.kind, ROW_NUMBER() OVER (PARTITION BY o.kind ORDER BY t.created_at, t.rowid)
        FROM tags t JOIN kind_names o ON o.name = lower(trim(t.name))
        WHERE t.deleted_at IS NULL AND t.kind IS NULL AND (t.made_by_user = 1 OR EXISTS (
          SELECT 1 FROM document_tags l
          WHERE l.tag_id = t.id AND l.source = 'user' AND l.deleted_at IS NULL));
      UPDATE tags SET kind = (SELECT o.kind FROM kind_own o WHERE o.id = tags.id), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (
          SELECT o.id FROM kind_own o WHERE o.place = 1 AND NOT EXISTS (
            SELECT 1 FROM tags k WHERE k.kind = o.kind AND k.deleted_at IS NULL));
      DROP TABLE kind_own;

      -- A Tag tagging made under a kind's name, with no one's changes, is that kind: the oldest
      -- becomes the kind's Tag where it has none yet, and the others are merged into it.
      CREATE TEMP TABLE kind_candidates (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, place INTEGER NOT NULL);
      INSERT INTO kind_candidates (id, kind, place)
        SELECT t.id, k.kind, ROW_NUMBER() OVER (PARTITION BY k.kind ORDER BY t.created_at, t.rowid)
        FROM tags t JOIN kind_names k ON k.name = lower(trim(t.name))
        WHERE t.deleted_at IS NULL AND t.kind IS NULL AND t.preset IS NULL AND t.made_by_user = 0;
      UPDATE tags SET kind = (SELECT c.kind FROM kind_candidates c WHERE c.id = tags.id),
          name = '', description = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (
          SELECT c.id FROM kind_candidates c WHERE c.place = 1 AND NOT EXISTS (
            SELECT 1 FROM tags k WHERE k.kind = c.kind AND k.deleted_at IS NULL));
      CREATE TEMP TABLE kind_merges (from_id TEXT PRIMARY KEY NOT NULL, into_id TEXT NOT NULL);
      INSERT INTO kind_merges (from_id, into_id)
        SELECT c.id, (SELECT k.id FROM tags k WHERE k.kind = c.kind AND k.deleted_at IS NULL
                      ORDER BY k.created_at, k.rowid LIMIT 1)
        FROM kind_candidates c
        WHERE NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = c.id AND t.kind IS NOT NULL);
      -- A Document with both keeps one link: the User's wins.
      UPDATE document_tags SET source = 'user', confidence = NULL, needs_review = 0,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE deleted_at IS NULL AND source = 'automatic' AND EXISTS (
          SELECT 1 FROM kind_merges m JOIN document_tags other ON other.tag_id = m.from_id
          WHERE m.into_id = document_tags.tag_id AND other.document_id = document_tags.document_id
            AND other.deleted_at IS NULL AND other.source = 'user');
      -- The links of a merged Tag move to the kind's Tag, deleted ones too, but those dropped
      -- here, which stay behind.
      CREATE TEMP TABLE kind_links_dropped (id TEXT PRIMARY KEY NOT NULL);
      -- One on a Document that has the kind's Tag already.
      INSERT INTO kind_links_dropped (id)
        SELECT l.id FROM document_tags l JOIN kind_merges m ON m.from_id = l.tag_id
        WHERE l.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM document_tags kept
          WHERE kept.tag_id = m.into_id AND kept.document_id = l.document_id
            AND kept.deleted_at IS NULL);
      -- Where the User took the kind's Tag off a Document, tagging's link under another name
      -- doesn't put it back, as a merge in the app never does.
      INSERT OR IGNORE INTO kind_links_dropped (id)
        SELECT l.id FROM document_tags l JOIN kind_merges m ON m.from_id = l.tag_id
        WHERE l.deleted_at IS NULL AND l.source = 'automatic' AND EXISTS (
          SELECT 1 FROM document_tags decided
          WHERE decided.tag_id = m.into_id AND decided.document_id = l.document_id
            AND decided.source = 'user');
      -- Two that would be one link to the kind's Tag leave one: the kind's Tag's own, else the
      -- User's, else the oldest. Deleted ones pair up by when they were deleted, as restoring a
      -- Document brings back what was deleted with it.
      INSERT OR IGNORE INTO kind_links_dropped (id)
        SELECT l.id FROM document_tags l JOIN kind_merges m ON m.from_id = l.tag_id
        WHERE EXISTS (
          SELECT 1 FROM document_tags other
          WHERE other.document_id = l.document_id AND other.id <> l.id
            AND other.deleted_at IS l.deleted_at
            AND (other.tag_id = m.into_id OR (
              other.tag_id IN (SELECT n.from_id FROM kind_merges n WHERE n.into_id = m.into_id)
              AND ((other.source = 'user') > (l.source = 'user')
                OR ((other.source = 'user') = (l.source = 'user')
                  AND (other.created_at, other.rowid) < (l.created_at, l.rowid))))));
      -- A dropped link is off its Document from now: one deleted with its Document no longer
      -- comes back with it.
      UPDATE document_tags SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (SELECT id FROM kind_links_dropped);
      UPDATE document_tags
        SET tag_id = (SELECT m.into_id FROM kind_merges m WHERE m.from_id = document_tags.tag_id),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE tag_id IN (SELECT from_id FROM kind_merges)
          AND id NOT IN (SELECT id FROM kind_links_dropped);
      DROP TABLE kind_links_dropped;
      UPDATE organize_review_tags
        SET tag_id = (SELECT m.into_id FROM kind_merges m WHERE m.from_id = organize_review_tags.tag_id),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE tag_id IN (SELECT from_id FROM kind_merges);
      -- Merged away, not deleted by anyone: it never waits in Recently deleted.
      UPDATE tags SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          purged_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (SELECT from_id FROM kind_merges);
      UPDATE organize_review_tags SET kind = (SELECT t.kind FROM tags t WHERE t.id = organize_review_tags.tag_id)
        WHERE tag_id IS NOT NULL;

      -- An uncertain Tag (a decision model's, in its review band) waits in Suggestions, for the
      -- User to confirm, beside what else waits for its Document; it is off the Document until then.
      INSERT INTO organize_review_items
        (id, document_id, placement, ticked, origin, edited, content_hash, state, created_at, updated_at)
        SELECT ${UUID_V4_SQL}, d.id, 'unchanged', 1, 'migrated', 0, d.content_hash, 'open',
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM documents d
        WHERE d.deleted_at IS NULL AND d.meeting_mind_id IS NULL
          AND EXISTS (
            SELECT 1 FROM document_tags l JOIN tags t ON t.id = l.tag_id AND t.deleted_at IS NULL
            WHERE l.document_id = d.id AND l.deleted_at IS NULL AND l.source = 'automatic'
              AND l.needs_review = 1)
          AND NOT EXISTS (
            SELECT 1 FROM organize_review_items i
            WHERE i.document_id = d.id AND i.state = 'open' AND i.deleted_at IS NULL);
      INSERT INTO organize_review_tags
        (id, item_id, tag_id, name, description, kind, added_by_user, made, created_at, updated_at)
        SELECT ${UUID_V4_SQL}, i.id, t.id, t.name, t.description, t.kind, 0, 0,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM document_tags l
        JOIN tags t ON t.id = l.tag_id AND t.deleted_at IS NULL
        JOIN documents d ON d.id = l.document_id AND d.deleted_at IS NULL AND d.meeting_mind_id IS NULL
        JOIN organize_review_items i ON i.document_id = l.document_id AND i.state = 'open'
          AND i.deleted_at IS NULL
        WHERE l.deleted_at IS NULL AND l.source = 'automatic' AND l.needs_review = 1
          AND NOT EXISTS (
            SELECT 1 FROM organize_review_tags r
            WHERE r.item_id = i.id AND r.tag_id = t.id AND r.deleted_at IS NULL);
      UPDATE document_tags SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE deleted_at IS NULL AND source = 'automatic' AND needs_review = 1
          AND tag_id IN (SELECT id FROM tags WHERE deleted_at IS NULL)
          AND document_id IN (
            SELECT id FROM documents WHERE deleted_at IS NULL AND meeting_mind_id IS NULL);

      DROP TABLE kind_merges;
      DROP TABLE kind_candidates;
      DROP TABLE kind_names;
    `,
};
