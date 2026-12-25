/**
 * The only way core modules store secrets (API keys, later OAuth tokens). It
 * enforces the policy on top of the `Keychain` adapter: on Linux without a
 * keyring, safeStorage falls back to "basic_text", which encrypts with a
 * hard-coded key. Secrets are then refused until the User explicitly accepts
 * plain-text storage on this device.
 */
import type { Keychain } from "./adapters";
import type { SecretStorageStatus } from "./api";
import { SecretStorageError, SecretsFileDamagedError } from "./errors";
import { isHeldToRead } from "./heldFile";
import type { SettingsStore } from "./settings";

/** A per-device value: accepting plain-text storage on one machine says nothing about another. */
const PLAIN_TEXT_ACCEPTED = "plainTextSecretsAccepted";

/** The whole file couldn't be read, damaged or held by another program, so it says nothing about one secret. */
export const isSecretsFileUnread = (error: unknown): boolean =>
  error instanceof SecretsFileDamagedError || isHeldToRead(error);

export type Secrets = ReturnType<typeof createSecrets>;

export function createSecrets(
  keychain: Keychain,
  settings: SettingsStore,
  /** Told every secret read or stored, so a log can leave it out of what it keeps. */
  remember: (secret: string) => void = () => undefined,
) {
  const plainTextAccepted = () => settings.readDeviceValue(PLAIN_TEXT_ACCEPTED) === true;

  const status = (): SecretStorageStatus => {
    const protection = keychain.protection();
    const accepted = plainTextAccepted();
    return {
      protection,
      plainTextAccepted: accepted,
      canSave: protection === "os" || (protection === "plain-text" && accepted),
    };
  };

  /**
   * The setting is the User's, not this store's: another store built before they
   * accepted (a profile shared by several data folders) reads it again here.
   */
  const allowAcceptedPlainText = () => {
    if (keychain.protection() === "plain-text" && plainTextAccepted()) keychain.allowPlainText();
  };

  allowAcceptedPlainText();

  const read = async (name: string): Promise<string | null> => {
    allowAcceptedPlainText();
    const secret = await keychain.get(name);
    if (secret) remember(secret);
    return secret;
  };

  /**
   * The secret, or null when it is absent or can't be read; `unreadable` tells
   * a saved secret this device can't open (e.g. the keyring changed) from a
   * missing one. The failure is logged once per secret per run.
   */
  const toldUnreadable = new Set<string>();
  const tryRead = async (name: string): Promise<{ secret: string | null; unreadable: boolean }> => {
    try {
      return { secret: await read(name), unreadable: false };
    } catch (error) {
      if (!toldUnreadable.has(name)) {
        toldUnreadable.add(name);
        console.error(`The secret "${name}" saved on this computer couldn't be read.`, error);
      }
      return { secret: null, unreadable: true };
    }
  };

  return {
    status,

    acceptPlainText(): SecretStorageStatus {
      settings.writeDeviceValue(PLAIN_TEXT_ACCEPTED, true);
      if (keychain.protection() === "plain-text") keychain.allowPlainText();
      return status();
    },

    get: read,

    tryRead,

    /** Returns null instead of throwing when a stored secret can't be read (e.g. the keyring changed), and logs it. */
    tryGet: async (name: string): Promise<string | null> => (await tryRead(name)).secret,

    async set(name: string, secret: string): Promise<void> {
      const { canSave, protection } = status();
      if (!canSave) throw new SecretStorageError(protection);
      allowAcceptedPlainText();
      remember(secret);
      await keychain.set(name, secret);
    },

    delete: (name: string) => keychain.delete(name),
  };
}
