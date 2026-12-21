/**
 * The dry-run fake's prompt handlers, one per registered shape that has `dryRun`, highest
 * priority first. The fake is started with plain `node`, so this registers the profile's
 * TypeScript loader before any shape loads: a shape may import `../fixtures` without its
 * extension, as the profile allows.
 */
export async function loadDryRunHandlers(shapesDir) {
  await import("./tsLoader.mjs");
  const { loadRegisteredShapes } = await import("./shapeRegistry.ts");
  const shapes = await loadRegisteredShapes(shapesDir);
  return shapes
    .filter((shape) => shape.dryRun)
    .map((shape) => ({ name: shape.name, ...shape.dryRun }))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.name.localeCompare(b.name));
}
