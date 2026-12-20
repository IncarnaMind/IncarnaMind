/**
 * Schema migrations. The `schema_migrations` table records each one applied, so
 * a migration with a lower number that lands after a higher one (tickets built
 * in parallel reserve numbers up front) still runs. Never edit a migration that
 * has shipped; add a new one.
 *
 * Sync-ready rules (ADR-0003), for every table:
 * - `id` is a random UUID generated on the device;
 * - `created_at` and `updated_at` are ISO 8601 UTC timestamps;
 * - `deleted_at` marks a soft delete, and queries ignore rows where it is set.
 */
export interface Migration {
  version: number;
  description: string;
  sql: string;
}
