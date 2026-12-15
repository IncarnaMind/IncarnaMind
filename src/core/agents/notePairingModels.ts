/**
 * Persisted model list, chosen/last-ran model, and permission mode per connected AI pairing
 * (#4442): lets the Note's box show the program's model and mode before the first request after a
 * restart without starting any program, and keeps choices across restarts.
 */
import type { OwnAiModel } from "../adapters";
import { isRecord } from "../errors";
import type { Database } from "../storage";

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars when parsing stored model values.
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface SavedPairingModels {
  models: OwnAiModel[];
  chosenModel: string | null;
  ranModel: string | null;
  ownMode: string | null;
  chosenMode: string | null;
}

interface PairingModelsRow {
  id: string;
  models: string;
  chosen_model: string | null;
  ran_model: string | null;
  own_mode: string | null;
  chosen_mode: string | null;
}

function parseModels(raw: string): OwnAiModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: OwnAiModel[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    if (
      typeof item.value !== "string" ||
      item.value === "" ||
      CONTROL.test(item.value) ||
      typeof item.resolvedModel !== "string" ||
      typeof item.displayName !== "string" ||
      typeof item.description !== "string"
    ) {
      continue;
    }
    out.push({
      value: item.value,
      resolvedModel: item.resolvedModel,
      displayName: item.displayName,
      description: item.description,
    });
  }
  return out;
}

export function hasAny(db: Database): boolean {
  return (
    db.get<{ found: number }>(
      "SELECT 1 AS found FROM own_ai_pairing_models WHERE deleted_at IS NULL LIMIT 1",
    ) !== undefined
  );
}

export function listPairingIds(db: Database): string[] {
  return db
    .all<{ pairing_id: string }>(
      "SELECT pairing_id FROM own_ai_pairing_models WHERE deleted_at IS NULL",
    )
    .map((row) => row.pairing_id);
}

export function read(db: Database, pairingId: string): SavedPairingModels | null {
  const row = db.get<PairingModelsRow>(
    `SELECT id, models, chosen_model, ran_model, own_mode, chosen_mode
     FROM own_ai_pairing_models
     WHERE pairing_id = ? AND deleted_at IS NULL`,
    [pairingId],
  );
  if (!row) return null;
  return {
    models: parseModels(row.models),
    chosenModel: row.chosen_model,
    ranModel: row.ran_model,
    ownMode: row.own_mode,
    chosenMode: row.chosen_mode,
  };
}

function readRow(db: Database, pairingId: string): PairingModelsRow | undefined {
  return db.get<PairingModelsRow>(
    `SELECT id, models, chosen_model, ran_model, own_mode, chosen_mode
     FROM own_ai_pairing_models
     WHERE pairing_id = ? AND deleted_at IS NULL`,
    [pairingId],
  );
}

function upsert(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  patch: Partial<{
    models: string;
    chosen_model: string | null;
    ran_model: string | null;
    own_mode: string | null;
    chosen_mode: string | null;
  }>,
): void {
  const existing = readRow(db, pairingId);
  if (existing) {
    const models = patch.models !== undefined ? patch.models : existing.models;
    const chosenModel =
      patch.chosen_model !== undefined ? patch.chosen_model : existing.chosen_model;
    const ranModel = patch.ran_model !== undefined ? patch.ran_model : existing.ran_model;
    const ownMode = patch.own_mode !== undefined ? patch.own_mode : existing.own_mode;
    const chosenMode = patch.chosen_mode !== undefined ? patch.chosen_mode : existing.chosen_mode;
    if (
      models === existing.models &&
      chosenModel === existing.chosen_model &&
      ranModel === existing.ran_model &&
      ownMode === existing.own_mode &&
      chosenMode === existing.chosen_mode
    ) {
      return;
    }
    db.run(
      `UPDATE own_ai_pairing_models
       SET models = ?, chosen_model = ?, ran_model = ?, own_mode = ?, chosen_mode = ?, updated_at = ?
       WHERE id = ?`,
      [models, chosenModel, ranModel, ownMode, chosenMode, at, existing.id],
    );
    return;
  }
  db.run(
    `INSERT INTO own_ai_pairing_models
       (id, pairing_id, models, chosen_model, ran_model, own_mode, chosen_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      pairingId,
      patch.models ?? "[]",
      patch.chosen_model ?? null,
      patch.ran_model ?? null,
      patch.own_mode ?? null,
      patch.chosen_mode ?? null,
      at,
      at,
    ],
  );
}

/**
 * Saves the latest model list for `pairingId`, dropping any saved `chosen_model` that the new list
 * no longer offers. Returns whether a saved `chosen_model` was dropped.
 */
export function saveModels(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  models: readonly OwnAiModel[],
): boolean {
  const existing = readRow(db, pairingId);
  const offered = new Set(models.map((each) => each.value));
  const dropChosen =
    existing?.chosen_model !== null &&
    existing?.chosen_model !== undefined &&
    !offered.has(existing.chosen_model);
  upsert(db, newId, at, pairingId, {
    models: JSON.stringify(models),
    ...(dropChosen && { chosen_model: null }),
  });
  return dropChosen;
}

export function saveChosenModel(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  model: string | null,
): void {
  upsert(db, newId, at, pairingId, { chosen_model: model });
}

export function saveRanModel(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  model: string,
): void {
  upsert(db, newId, at, pairingId, { ran_model: model });
}

export function saveOwnMode(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  mode: string,
): void {
  upsert(db, newId, at, pairingId, { own_mode: mode });
}

export function saveChosenMode(
  db: Database,
  newId: () => string,
  at: string,
  pairingId: string,
  mode: string | null,
): void {
  upsert(db, newId, at, pairingId, { chosen_mode: mode });
}

/** Clears saved models and last-ran model (and chosen model unless `keepChosen`) for pairings whose binary was replaced. */
export function clearModels(
  db: Database,
  at: string,
  pairingIds: readonly string[],
  opts?: { keepChosen?: boolean },
): void {
  for (const pairingId of pairingIds) {
    if (opts?.keepChosen) {
      db.run(
        `UPDATE own_ai_pairing_models
         SET models = '[]', ran_model = NULL, updated_at = ?
         WHERE pairing_id = ? AND deleted_at IS NULL`,
        [at, pairingId],
      );
    } else {
      db.run(
        `UPDATE own_ai_pairing_models
         SET models = '[]', chosen_model = NULL, ran_model = NULL, updated_at = ?
         WHERE pairing_id = ? AND deleted_at IS NULL`,
        [at, pairingId],
      );
    }
  }
}

/** Clears saved modes and models when a custom program command changes or is cleared. */
export function clearPairingState(db: Database, at: string, pairingId: string): void {
  db.run(
    `UPDATE own_ai_pairing_models
     SET models = '[]', chosen_model = NULL, ran_model = NULL, own_mode = NULL, chosen_mode = NULL, updated_at = ?
     WHERE pairing_id = ? AND deleted_at IS NULL`,
    [at, pairingId],
  );
}

/** Soft-deletes saved model and mode state when the connection is removed. */
export function dropPairing(db: Database, at: string, pairingId: string): void {
  db.run(
    `UPDATE own_ai_pairing_models
     SET deleted_at = ?, updated_at = ?
     WHERE pairing_id = ? AND deleted_at IS NULL`,
    [at, at, pairingId],
  );
}
