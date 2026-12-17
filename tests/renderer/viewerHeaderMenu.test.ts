import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/i18n", () => ({ useT: () => (key: string) => key }));

import { narrowMenuTools } from "../../src/renderer/src/viewer/narrowToolsMenu";

describe("the Document viewer's menu", () => {
  test.each([900, 1440])("offers Keep open and Select area at %i pixels", (width) => {
    const content = narrowMenuTools({
      width,
      hasCheck: true,
      preview: true,
      keep: () => undefined,
      areaActive: false,
      onToggleArea: () => undefined,
      extra: null,
      close: () => undefined,
    });
    const menu = renderToStaticMarkup(content);
    expect(menu).toContain('data-testid="viewer-menu-keep"');
    expect(menu).toContain('data-testid="viewer-menu-area-select"');
  });
});
