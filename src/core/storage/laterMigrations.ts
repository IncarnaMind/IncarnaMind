import { indexMigrations } from "./indexMigrations";
import type { Migration } from "./migrations";
import { noteMigrations } from "./noteMigrations";
import { ownAiMigrations } from "./ownAiMigrations";

export const laterMigrations: readonly Migration[] = [
  ...indexMigrations,
  ...ownAiMigrations,
  ...noteMigrations,
];
