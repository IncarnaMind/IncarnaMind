import { CHECKPOINT_REASONS, type CheckpointReason } from "../api";
import { InvalidInputError } from "../errors";

export const isReason = (value: unknown): value is CheckpointReason =>
  CHECKPOINT_REASONS.some((reason) => reason === value);

export function parseReason(value: unknown): CheckpointReason {
  if (!isReason(value))
    throw new InvalidInputError(`"${String(value)}" isn't why a Checkpoint is saved.`);
  return value;
}
