import type { Migration } from "./types";

export const migration: Migration = {
  version: 141,
  description:
    "Organize keeps no model of its own: the one it kept is dropped, and the Library's choice stays as it was (#2835)",
  // Under Automatic, only Organize used the model it kept, `organizeWith`; tagging followed
  // Automatic's pick. Making the kept model the choice would move Tags to another service in the
  // background, so it is dropped instead: Tags stay where they were, and Organize follows the
  // choice, asking for consent when the User runs it. Nothing else in the record changes, the
  // switch and its turn-ons included, and no consent is recorded.
  sql: `
      UPDATE device_settings
        SET value = json_remove(value, '$.organizeWith'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE key = 'library' AND deleted_at IS NULL AND json_valid(value)
          AND json_type(value, '$.organizeWith') IS NOT NULL;
    `,
};
