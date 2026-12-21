import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";

const MIN_SAFE_INT = Number.MIN_SAFE_INTEGER;
const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;

/**
 * Strips top-level `"$schema"` and Zod v4's redundant JS safe-integer min/max bounds from an
 * emitted JSON Schema object while preserving every real constraint (`minimum: 0`, etc.) (#4043, #4213).
 */
function stripSchemaNoise(value: unknown, isRoot = false): unknown {
  if (Array.isArray(value)) return value.map((item) => stripSchemaNoise(item, false));
  if (value === null || typeof value !== "object") return value;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const isInt = src.type === "integer";
  for (const [key, val] of Object.entries(src)) {
    if (isRoot && key === "$schema") continue;
    if (isInt && key === "minimum" && val === MIN_SAFE_INT) continue;
    if (isInt && key === "maximum" && val === MAX_SAFE_INT) continue;
    out[key] = stripSchemaNoise(val, false);
  }
  return out;
}

/**
 * Wraps a Standard Schema input shape so `tools/list` omits `"$schema"` and redundant JS safe-int
 * bounds while keeping Zod runtime validation (`~standard.validate`) identical (#4043, #4213).
 */
export function compactInputSchema<T extends StandardSchemaWithJSON>(schema: T): T {
  const std = schema["~standard"];
  const jsonSchema = std.jsonSchema;
  const wrapped = Object.create(schema) as T;
  Object.defineProperty(wrapped, "~standard", {
    value: {
      ...std,
      jsonSchema: {
        ...jsonSchema,
        input(options: Parameters<typeof jsonSchema.input>[0]) {
          return stripSchemaNoise(jsonSchema.input.call(jsonSchema, options), true) as Record<
            string,
            unknown
          >;
        },
      },
    },
    enumerable: true,
  });
  return wrapped;
}

/**
 * Wraps a Standard Schema output shape so `tools/list` advertises `{ type: "object" }` (matching
 * MCP's structuredContent wire contract without shipping kilobytes of output field descriptions on
 * every request), while keeping full Zod runtime validation (`~standard.validate`) intact (#4213).
 */
export function compactOutputSchema<T extends StandardSchemaWithJSON>(schema: T): T {
  const std = schema["~standard"];
  const jsonSchema = std.jsonSchema;
  const wrapped = Object.create(schema) as T;
  Object.defineProperty(wrapped, "~standard", {
    value: {
      ...std,
      jsonSchema: {
        ...jsonSchema,
        output() {
          return { type: "object" };
        },
      },
    },
    enumerable: true,
  });
  return wrapped;
}
