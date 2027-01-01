/**
 * The storage port: the only way the core talks to SQLite.
 *
 * Everything above this interface is plain SQL, so swapping the driver means
 * writing one new adapter (see `./index.ts`), not touching queries. ADR-0008
 * keeps the storage layer swappable.
 */

export type SqlValue = null | number | bigint | string | Uint8Array;

export interface Database {
  /** Runs one or more statements without parameters (migrations, pragmas). */
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlValue[]): void;
  get<Row>(sql: string, params?: readonly SqlValue[]): Row | undefined;
  all<Row>(sql: string, params?: readonly SqlValue[]): Row[];
  /**
   * Streams rows as column-value tuples without materializing the full result set in memory;
   * `onRow` returning `false` ends the read there. Optional on the port so alternate drivers
   * that omit it fall back to `all` or SQL.
   */
  eachRow?(
    sql: string,
    params: readonly SqlValue[],
    onRow: (row: readonly SqlValue[]) => boolean | undefined | void,
  ): void;
  /** Runs `fn` in a transaction: commits if it returns, rolls back if it throws. Nested calls join the outer one. */
  transaction<T>(fn: () => T): T;
  /** Number of rolled-back transactions on this connection, so stamp-keyed caches never reuse a rewound stamp. */
  rollbacks?(): number;
  /**
   * Runs `fn`, whose writes nobody waits for: while another program holds the database locked they
   * are refused after a moment, and once one was, at once, rather than hold the app (#5195). The
   * caller tries again later. `fn` returns once its writes are done: not a promise.
   */
  background<T>(fn: () => T): T;
  /** Closing an already closed database does nothing. */
  close(): void;
}
