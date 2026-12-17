import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/i18n", () => ({ useT: () => (key: string) => key }));

import { viewerMenuTools } from "../../src/renderer/src/viewer/narrowToolsMenu";

describe("the Document viewer's menu", () => {
  test("offers Keep open and Select area", () => {
    const content = viewerMenuTools({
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
