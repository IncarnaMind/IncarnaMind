import { SecretsFileDamagedError, TranslatableError } from "./errors";
import { isHeldToRead } from "./heldFile";

/**
 * A sign-in record is there but can't be read: its key is gone (a reset keychain,
 * a Mac restored without one), or what it holds isn't a record. It is never
 * replaced by reading it or by starting a sign-in; only a completed sign-in
 * writes over it.
 */
export class SignInRecordUnreadableError extends TranslatableError {
  override name = "SignInRecordUnreadableError";
  constructor(
    readonly provider: string,
    options?: ErrorOptions,
  ) {
    super({ key: "error.signIn.unreadable", values: { provider } }, options);
  }
}

/**
 * The file that keeps sign-ins exists but can't be read at all, so no record can
 * be found in it and a new sign-in could not be saved either: it is damaged, or
 * another program holds it for a moment. Signing in again cannot fix a damaged
 * one, so it is not offered as the way out.
 */
export class SignInStoreUnreadableError extends TranslatableError {
  override name = "SignInStoreUnreadableError";
  constructor(
    readonly provider: string,
    options?: ErrorOptions,
  ) {
    const held = isHeldToRead(options?.cause);
    super(
      {
        key: held ? "error.signIn.storeHeld" : "error.signIn.storeUnreadable",
        values: { provider },
      },
      options,
    );
  }
}

/** A record, or the whole store, that can't be read: no sign-in can be used from it. */
export const isSignInUnreadable = (
  error: unknown,
): error is SignInRecordUnreadableError | SignInStoreUnreadableError =>
  error instanceof SignInRecordUnreadableError || error instanceof SignInStoreUnreadableError;

/** The error for a sign-in whose record the secret store couldn't read. */
export const signInUnreadable = (provider: string, cause: unknown) =>
  cause instanceof SecretsFileDamagedError || isHeldToRead(cause)
    ? new SignInStoreUnreadableError(provider, { cause })
    : new SignInRecordUnreadableError(provider, { cause });

/** The store is only held by another program, so its sign-ins are still there. */
export const isSignInStoreHeld = (error: unknown): boolean =>
  error instanceof SignInStoreUnreadableError && isHeldToRead(error.cause);

/** It can't be read now or later, as a store that is only held can. */
export const isSignInLost = (error: unknown): boolean =>
  isSignInUnreadable(error) && !isSignInStoreHeld(error);
