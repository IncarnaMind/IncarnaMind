/**
 * Minimal declarations for js-yaml (v4, MIT), already in the lockfile.
 * Only `load` with the safe `CORE_SCHEMA` is used so YAML is never evaluated.
 */
declare module "js-yaml" {
  export const CORE_SCHEMA: unknown;
  export const JSON_SCHEMA: unknown;

  export interface LoadOptions {
    schema?: unknown;
    json?: boolean;
  }

  export function load(str: string, opts?: LoadOptions): unknown;
}
