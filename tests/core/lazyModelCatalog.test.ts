import { describe, expect, it, vi } from "vitest";
import * as eager from "../../src/core/providers/catalog";
import * as lazy from "../../src/core/providers/catalog/renderer";

describe("renderer lazy model catalog loader", () => {
  it("keeps models.json unloaded until requested, then matches the eager catalog rules", async () => {
    const listener = vi.fn();
    const unsubscribe = lazy.subscribeModelCatalog(listener);
    try {
      expect(lazy.modelCatalogVersion()).toBe(0);
      // Before models.json loads, catalogMenu only knows the provider's role models, so a non-role
      // catalog model (like claude-sonnet-4-6) isn't in the menu yet.
      expect(lazy.catalogMenu("anthropic")).not.toContain("claude-sonnet-4-6");

      await lazy.ensureModelCatalog();
      expect(lazy.modelCatalogVersion()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);

      expect(lazy.catalogMenu("anthropic")).toContain("claude-sonnet-4-6");
      expect(lazy.providersWithModels()).toEqual(eager.providersWithModels());
      expect(lazy.catalogMenu("anthropic")).toEqual(eager.catalogMenu("anthropic"));
      expect(lazy.catalogModels("anthropic")).toEqual(eager.catalogModels("anthropic"));
      expect(lazy.catalogModel("anthropic", "claude-sonnet-4-6")).toEqual(
        eager.catalogModel("anthropic", "claude-sonnet-4-6"),
      );
      expect(lazy.catalogFacts("anthropic", "claude-sonnet-4-6")).toEqual(
        eager.catalogFacts("anthropic", "claude-sonnet-4-6"),
      );
      expect(lazy.isNonChatModel("openai", "text-embedding-3-small")).toBe(
        eager.isNonChatModel("openai", "text-embedding-3-small"),
      );
      expect(lazy.cannotAnswerReason("openai", "text-embedding-3-small")).toBe(
        eager.cannotAnswerReason("openai", "text-embedding-3-small"),
      );
      const listed = new Set(["claude-sonnet-4-6"]);
      expect(lazy.otherModel("anthropic", "claude-sonnet-4-6", listed)).toEqual(
        eager.otherModel("anthropic", "claude-sonnet-4-6", listed),
      );
      expect(lazy.modelsProviderOfKind("qwen", "intl")).toBe(
        eager.modelsProviderOfKind("qwen", "intl"),
      );

      await lazy.ensureModelCatalog();
      expect(lazy.modelCatalogVersion()).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});
