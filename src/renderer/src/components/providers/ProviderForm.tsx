import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  ChatProvider,
  ConnectionTestResult,
  SecretStorageStatus,
  TestChatConnectionInput,
} from "../../../../core/api";
import type { DataUse } from "../../../../core/providers/catalog";
import {
  catalogProvider,
  dataUseOf,
  endpointOf,
  fieldAccepts,
  fieldUrl,
  isPreset,
  kindOfCatalogId,
} from "../../../../core/providers/catalog/providers";
import type { Endpoint } from "../../../../core/providers/catalog/types";
import { checkApiKey } from "../../../../shared/apiKey";
import type { MessageKey } from "../../../../shared/i18n";
import { modelName } from "../../../../shared/modelName";
import { core } from "../../core";
import { dayOf } from "../../dates";
import { errorMessage, serviceSaidText } from "../../errors";
import { useLanguage, useT } from "../../i18n";
import type { KeyRefusal } from "../../keyRefusals";
import { KeyCharacterLine } from "../KeyCharacterLine";
import { MetaLine } from "../MetaLine";
import { LineAction, type ProblemAction, ProblemMark } from "../ProblemLine";
import { PopUpSelect } from "../settings/PopUpButton";
import {
  SettingsGroup,
  SettingsHelp,
  SettingsRow,
  SettingsSection,
} from "../settings/SettingsGroup";
import {
  errorTextClass,
  fieldClass,
  hintClass,
  noticeClass,
  primaryButtonClass,
  segmentClass,
  segmentedClass,
  successTextClass,
} from "../ui";
import { SecretStorageProblem, useSecretStorage } from "../useSecretStorage";
import { KeyHelp } from "./KeyHelp";
import { KeyCheckLine, useKeyCheck } from "./keyCheck";
import { ProviderDataUseLine } from "./ProviderDataUseNotice";
import { SendsLine } from "./SendsLine";
import {
  defaultRegion,
  keyProviderName,
  regionName,
  regionsListed,
  shortProviderName,
  testErrorKey,
  useProviderKey,
} from "./shared";

type CatalogId = string;

const suggestedModel = (kind: CatalogId): string => catalogProvider(kind)?.roles.answers ?? "";

/** What a provider's address field holds when it is chosen. */
const fieldDefault = (kind: CatalogId): string => {
  const provider = catalogProvider(kind);
  return (provider && endpointOf(provider, "")?.field?.default) ?? "";
};

const sameServer = (
  provider: ChatProvider,
  kind: CatalogId,
  endpoint: string,
  fieldAddress: string | null,
) =>
  (provider.catalogId ?? provider.kind) === kind &&
  (fieldAddress !== null ? provider.baseUrl === fieldAddress : provider.endpoint === endpoint);

/** A hosted provider's regions as a segmented choice at a Settings row's end: still radio buttons. */
function RegionChoice({
  name,
  labelId,
  groupRef,
  regions,
  value,
  label,
  onChange,
}: {
  name: string;
  labelId: string;
  groupRef: RefObject<HTMLDivElement | null>;
  regions: readonly Endpoint[];
  value: string | undefined;
  label(region: Endpoint): string;
  onChange(region: string): void;
}) {
  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-labelledby={labelId}
      data-testid="provider-region"
      className={segmentedClass}
    >
      {regions.map((region) => (
        <label key={region.id} className={segmentClass}>
          <input
            type="radio"
            name={name}
            value={region.id}
            checked={region.id === value}
            onChange={() => onChange(region.id)}
            className="sr-only"
          />
          {label(region)}
        </label>
      ))}
    </div>
  );
}

/**
 * Paste a key for a service in Settings › AI (saved for transcription and
 * search jobs alone), test the connection, and use it.
 */
export function ProviderForm({
  providers,
  onSaved,
  only: kind,
  refused = null,
  initialEndpoint = null,
}: {
  /** Saved providers, to tell the User when a key is already stored. */
  providers: readonly ChatProvider[];
  /** `keyNotChecked`: Local mode stopped the key's test, so it was saved unchecked. */
  onSaved(provider: ChatProvider, keyNotChecked?: boolean): void;
  /** The provider this form sets up. */
  only: CatalogId;
  /** A key its provider refused: the form says so by the key and focuses it. */
  refused?: KeyRefusal | null;
  initialEndpoint?: string | null;
}) {
  const t = useT();
  const id = useId();
  const language = useLanguage();
  const [endpointId, setEndpointId] = useState(
    refused?.endpoint ?? initialEndpoint ?? defaultRegion(kind, language),
  );
  const key = useProviderKey();
  const { apiKey } = key;
  const [fieldValue, setFieldValue] = useState(() => fieldDefault(kind));
  const modelId = refused?.modelId ?? suggestedModel(kind);
  const [busy, setBusy] = useState<"saving" | null>(null);
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [notChecked, setNotChecked] = useState(false);
  const [testedRegion, setTestedRegion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const secretState = useSecretStorage();
  const { storage: secretStorage, accept: acceptPlainText } = secretState;

  const refusedHere = refused !== null && refused.catalogId === kind;
  const keyField = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the form opens on it.
  useEffect(() => {
    if (!refused) return;
    keyField.current?.scrollIntoView({ block: "center" });
    keyField.current?.focus({ preventScroll: true });
  }, []);
  const outcome = useRef<HTMLDivElement>(null);
  const keyLine = useRef<HTMLDivElement>(null);
  const regionGroup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (test?.ok === false || error) outcome.current?.scrollIntoView({ block: "nearest" });
  }, [test, error]);
  const catalog = catalogProvider(kind);
  const words = language === "zh-CN" ? "zh" : "en";
  const endpoint = catalog ? endpointOf(catalog, endpointId) : undefined;
  const field = endpoint?.field;
  const fieldUsed = (fieldValue || field?.choices?.[0]?.value || "").trim();
  const fieldAddress =
    endpoint && field && fieldAccepts(field, fieldUsed) ? fieldUrl(endpoint, fieldUsed) : null;
  const saved = providers.find((each) => sameServer(each, kind, endpoint?.id ?? "", fieldAddress));
  const keyRequired = catalog?.apiKey === "required";
  const hasKey = key.text !== "" || Boolean(saved?.hasApiKey);
  const keyBlocked = key.text !== "" && secretStorage !== null && !secretStorage.canSave;
  const missing: MessageKey | null =
    field && fieldAddress === null
      ? "providers.form.needsField"
      : keyRequired && !hasKey
        ? "providers.form.needsKey"
        : null;
  const complete = missing === null && key.stray === null;
  const keyCheck = useKeyCheck(kind, apiKey);
  useEffect(() => {
    if (keyCheck.blocked) keyLine.current?.scrollIntoView({ block: "nearest" });
  }, [keyCheck.blocked]);
  const shortName = (option: CatalogId) => shortProviderName(option, t, language);

  const typeKey = (value: string) => {
    key.type(value);
    setNotChecked(false);
    const { key: given } = checkApiKey(value);
    if (given === key.text) return;
    setTest(null);
    setError(null);
  };

  // A key already typed stays: the User's pick decides its host, and nothing is sent until they send it.
  const chooseRegion = (region: string) => {
    setEndpointId(region);
    setTest(null);
    setError(null);
  };

  // The one way a key reaches the other region's host, by the User pressing the refusal's button.
  const sendTo = (region: Endpoint) => {
    flushSync(() => chooseRegion(region.id));
    regionGroup.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
    void run(region);
  };

  const changeField = (value: string) => {
    setFieldValue(value);
    setTest(null);
    setError(null);
  };

  const input = (on: Endpoint | undefined = endpoint): TestChatConnectionInput => ({
    kind: kindOfCatalogId(kind),
    ...(isPreset(catalog) && { catalogId: kind }),
    modelId: modelId.trim(),
    ...(on ? { endpoint: on.id } : {}),
    ...(field ? { endpointValue: fieldUsed } : {}),
    ...(key.text ? { apiKey: key.text } : {}),
  });

  /** One button: the key is tested as it saves, and a failure stays here, in plain words. */
  const run = async (on?: Endpoint) => {
    const request = input(on);
    setBusy("saving");
    setError(null);
    setTest(null);
    setNotChecked(false);
    setTestedRegion((on ?? endpoint)?.id ?? null);
    try {
      const result = await core.testChatConnection(request);
      const notChecked = !result.ok && result.error.kind === "local-mode";
      if (!result.ok && !notChecked) {
        setTest(result);
        return;
      }
      const provider = await core.saveChatProvider({
        ...request,
        keepDefault: "always",
        jobsOnly: true,
      });
      key.clear();
      setNotChecked(notChecked);
      onSaved(provider, notChecked);
    } catch (failure) {
      setError(errorMessage(failure, t));
    } finally {
      setBusy(null);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!keyCheck.blocked) void run();
  };

  const siteOf = (url: string | undefined) => {
    try {
      return url ? new URL(url).host : "";
    } catch {
      return "";
    }
  };
  const site = siteOf(endpoint?.keyUrl ?? catalog?.keyUrl);
  const providerName = keyProviderName(kind, t, language);
  const refusedOn =
    catalog && catalog.endpoints.length > 1 ? endpointOf(catalog, testedRegion) : undefined;
  const badKeyLine = refusedOn
    ? t("providers.form.badKeyAt", {
        host: siteOf(refusedOn.baseUrl),
        region: refusedOn.label[words],
        site: siteOf(refusedOn.keyUrl ?? catalog?.keyUrl),
      })
    : t("providers.form.badKey", { provider: providerName, site });
  const otherRegion =
    refusedOn && catalog ? catalog.endpoints.find((each) => each.id !== refusedOn.id) : undefined;
  const sendToWhere =
    otherRegion &&
    t("providers.form.sendTo.aria", {
      region: regionName(otherRegion, t, language),
      host: siteOf(otherRegion.baseUrl),
    });
  const shownName = (id: string) =>
    modelName(id, { kind: kindOfCatalogId(kind), endpoint: endpoint?.id });

  const regionChoices =
    catalog && catalog.endpoints.length > 1 ? regionsListed(catalog.endpoints) : [];
  const wide = `${fieldClass} block w-full`;
  const fieldHintId = `${id}-field-hint`;
  const sends = (
    <ProviderSendsLine provider={providerName} dataUse={catalog && dataUseOf(catalog, false)} />
  );

  return (
    <form data-testid="provider-form" onSubmit={submit} className="flex flex-col gap-6">
      <SettingsSection>
        <SettingsGroup>
          {regionChoices.length > 0 && (
            <SettingsRow
              label={t("providers.form.region")}
              labelId={`${id}-region`}
              control={
                <RegionChoice
                  name={`${id}-region`}
                  labelId={`${id}-region`}
                  groupRef={regionGroup}
                  regions={regionChoices}
                  value={endpoint?.id}
                  label={(region) => regionName(region, t, language)}
                  onChange={chooseRegion}
                />
              }
            />
          )}
          {field && (
            <SettingsRow
              label={field.label[words]}
              htmlFor={`${id}-field`}
              detailId={fieldHintId}
              detail={
                field.hint && <span data-testid="provider-field-hint">{field.hint[words]}</span>
              }
              control={
                field.choices ? (
                  <PopUpSelect
                    id={`${id}-field`}
                    data-testid="provider-field"
                    aria-describedby={field.hint ? fieldHintId : undefined}
                    value={fieldUsed}
                    onChange={(event) => changeField(event.target.value)}
                    className="max-w-64"
                  >
                    {field.choices.map((option) => (
                      <option key={option.value} value={option.value}>
                        {`${option.label[words]} · ${option.value}`}
                      </option>
                    ))}
                  </PopUpSelect>
                ) : undefined
              }
            >
              {!field.choices && (
                <input
                  id={`${id}-field`}
                  data-testid="provider-field"
                  aria-describedby={field.hint ? fieldHintId : undefined}
                  value={fieldValue}
                  onChange={(event) => changeField(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className={wide}
                />
              )}
            </SettingsRow>
          )}
          <SettingsRow
            label={keyRequired ? t("providers.form.apiKey") : t("providers.form.apiKeyOptional")}
            htmlFor={`${id}-key`}
          >
            <input
              id={`${id}-key`}
              type="password"
              value={apiKey}
              onChange={(event) => typeKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              ref={keyField}
              aria-invalid={key.stray ? true : undefined}
              aria-describedby={
                key.stray ? `${id}-stray` : refusedHere ? `${id}-refused` : undefined
              }
              className={wide}
            />
            {key.stray && <KeyCharacterLine id={`${id}-stray`} stray={key.stray} />}
            {refusedHere && <KeyRefusedLine id={`${id}-refused`} refused={refused} />}
            {saved?.hasApiKey && (
              <span className={hintClass}>{t("providers.form.apiKeySaved")}</span>
            )}
            <div ref={keyLine} className="mt-1 empty:mt-0">
              <KeyCheckLine
                check={keyCheck.check}
                provider={shortName(kind)}
                nameOf={shortName}
                onAnyway={() => keyCheck.agree()}
              />
            </div>
          </SettingsRow>
        </SettingsGroup>
        <SettingsHelp className="empty:hidden">
          {catalog && (
            <KeyHelp
              key={`${kind}:${endpoint?.id}`}
              catalog={catalog}
              keyUrl={endpoint?.keyUrl ?? catalog.keyUrl}
              provider={shortName(kind)}
              firstRun={false}
            />
          )}
          {sends}
        </SettingsHelp>
      </SettingsSection>

      <SecretStorageProblem state={secretState} />
      {secretStorage && !secretStorage.canSave && (
        <SecretStorageNotice status={secretStorage} onAccept={() => void acceptPlainText()} />
      )}

      <div className="flex flex-col gap-3">
        <div data-setup-foot className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            data-testid="provider-use-key"
            disabled={!complete || keyBlocked || keyCheck.blocked || busy !== null}
            className={primaryButtonClass}
          >
            {busy ? t("providers.form.checking") : t("providers.form.useKey")}
          </button>
          {missing && (
            <span
              data-testid="provider-use-key-why"
              className="text-small leading-[18px] text-ink-meta"
            >
              {missing === "providers.form.needsField" && field
                ? t(missing, { field: field.label[words] })
                : t(missing, { provider: providerName })}
            </span>
          )}
        </div>

        {notChecked && <KeyNotCheckedLine provider={providerName} />}

        {(test?.ok === false || error) && (
          <div ref={outcome} className="flex flex-col gap-3">
            {test && !test.ok && (
              <TestResult
                result={test}
                model={shownName(modelId)}
                {...(test.error.kind === "auth" && site ? { line: badKeyLine } : {})}
                {...(test.error.kind === "auth" &&
                  otherRegion && {
                    action: {
                      label: t("providers.form.sendTo", {
                        region: regionName(otherRegion, t, language),
                      }),
                      ariaLabel: sendToWhere,
                      title: sendToWhere,
                      testId: "provider-send-other-region",
                      onClick: () => sendTo(otherRegion),
                    },
                  })}
              />
            )}
            {error && (
              <p role="alert" className={errorTextClass}>
                <ProblemMark />
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </form>
  );
}

/** Beside a refused key: who refused it, and when. */
export function KeyRefusedLine({ id, refused }: { id: string; refused: KeyRefusal }) {
  const t = useT();
  const language = useLanguage();
  const provider = keyProviderName(refused.catalogId, t, language);
  const when = refused.at ? dayOf(new Date(refused.at), new Date(), language, t) : null;
  return (
    <span id={id} data-testid="provider-key-refused" role="status" className={hintClass}>
      {refused.kind === "out-of-credit"
        ? t("answer.error.out-of-credit")
        : when
          ? t("providers.form.keyRefused", { provider, when })
          : t("providers.form.keyRefusedNow", { provider })}
    </span>
  );
}

export function KeyNotCheckedLine({ provider }: { provider: string }) {
  const t = useT();
  return (
    <span data-testid="provider-key-not-checked" role="status" className={hintClass}>
      {t("providers.key.notChecked", { provider })}
    </span>
  );
}

/**
 * Above the button that chooses the chat model's provider: what goes to it.
 * Choosing it is the consent for all of that (ADR-0022).
 */
export function ProviderSendsLine({ provider, dataUse }: { provider: string; dataUse?: DataUse }) {
  return (
    <div className="flex flex-col">
      <SendsLine provider={provider} />
      {dataUse && <ProviderDataUseLine dataUse={dataUse} />}
    </div>
  );
}

/**
 * A provider's own error message, readable: some send their JSON error body
 * (e.g. `{"error_type":"authentication_error","message":"…"}`), whose
 * message, or else its type, says it in words.
 */
function readableMessage(message: string): string {
  const text = message.trim();
  if (!text.startsWith("{")) return message;
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const inner = body.error;
    const nested =
      inner && typeof inner === "object" ? (inner as Record<string, unknown>).message : inner;
    const said = [body.message, nested, body.detail].find(
      (each): each is string => typeof each === "string" && each.trim() !== "",
    );
    if (said) return said;
    // Only a type, e.g. "authentication_error": as words.
    return typeof body.error_type === "string" ? body.error_type.replaceAll("_", " ") : message;
  } catch {
    return message;
  }
}

/** A connection test's outcome. A test sends nothing of the User's, so it asks nothing (ADR-0022). */
export function TestResult({
  result,
  line: ownLine,
  model,
  action,
}: {
  result: ConnectionTestResult;
  /** Says it in the provider's own terms (a refused key), in place of the general line. */
  line?: string;
  /** The model that was tried, for a line that names it. */
  model?: string;
  /** What the User can do about it, after the line. */
  action?: ProblemAction;
}) {
  const t = useT();
  if (result.ok) {
    return (
      <p data-testid="connection-test" className={successTextClass}>
        {t("providers.test.ok")}
      </p>
    );
  }
  const { wording } = result.error;
  const badKey = wording?.key === "error.provider.keyCharacter" ? wording : null;
  const line = badKey
    ? t(badKey.key, badKey.values)
    : (ownLine ?? t(testErrorKey(result.error.kind), { model: model ?? "" }));
  const serviceSaid =
    !badKey && result.error.kind === "unknown"
      ? serviceSaidText(readableMessage(result.error.message), t)
      : undefined;
  return (
    <div data-testid="connection-test" role="alert" className={errorTextClass}>
      <div className="flex items-baseline">
        <ProblemMark className="mr-1.5 shrink-0 translate-y-0.5" />
        <MetaLine parts={[line, action && <LineAction action={action} />]} />
      </div>
      {/* For an unknown refusal, the provider's own words are often the only clue. */}
      {serviceSaid && (
        <p
          data-service-said="true"
          className="mt-1 text-small leading-[18px] break-words text-ink-meta"
        >
          {serviceSaid}
        </p>
      )}
    </div>
  );
}

/** Linux without a keyring (safeStorage "basic_text"), or no encryption at all. */
export function SecretStorageNotice({
  status,
  onAccept,
}: {
  status: SecretStorageStatus;
  onAccept(): void;
}) {
  const t = useT();
  if (status.protection === "unavailable") {
    return (
      <p role="alert" className={noticeClass}>
        {t("providers.secrets.unavailable")}
      </p>
    );
  }
  return (
    <div role="alert" data-testid="plain-text-secrets" className={noticeClass}>
      <p className="text-ink">{t("providers.secrets.plainText.title")}</p>
      <p className="mt-1">{t("providers.secrets.plainText.body")}</p>
      <label className="mt-2 flex items-start gap-2">
        <input
          type="checkbox"
          checked={status.plainTextAccepted}
          onChange={onAccept}
          className="mt-[3px] size-4 shrink-0 accent-ink"
        />
        <span>{t("providers.secrets.plainText.accept")}</span>
      </label>
    </div>
  );
}
