import { describe, expect, it, vi } from "vitest";
import {
  catalogModels,
  ensureModelCatalog,
  modelCatalogVersion,
  providersWithModels,
  subscribeModelCatalog,
} from "../../src/core/providers/catalog/renderer";

describe("renderer lazy model catalog loader", () => {
  it("keeps models.json unloaded until requested, then loads and notifies subscribers", async () => {
    const before = modelCatalogVersion();
    const listener = vi.fn();
    const unsubscribe = subscribeModelCatalog(listener);
    try {
      expect(before).toBe(0);
      await ensureModelCatalog();
      expect(modelCatalogVersion()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(providersWithModels().length).toBeGreaterThan(0);
      expect(catalogModels("anthropic").length).toBeGreaterThan(0);

      await ensureModelCatalog();
      expect(modelCatalogVersion()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});
