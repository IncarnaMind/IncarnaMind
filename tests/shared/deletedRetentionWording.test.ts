import { expect, test } from "vitest";
import { messages as en } from "../../src/shared/i18n/en/deleted";
import { messages as zh } from "../../src/shared/i18n/zh-CN/deleted";

test("Recently deleted says that expiry is handled when the app next starts", () => {
  expect(en["deleted.intro"]).toMatch(/30 days.*next start/i);
  expect(zh["deleted.intro"]).toMatch(/30 天.*下次启动/);
});
