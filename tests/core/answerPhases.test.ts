/**
 * What an Answer's meta line says it is doing ("answer.phase" events):
 * waiting for the User to allow its Question to go to a cloud service, the
 * local model loading, searching the Documents, writing. Against a stub of
 * Ollama's API, which takes a while to load a model, and a scripted cloud model.
 */
import { describe, expect, test } from "vitest";
import { translate } from "../../src/shared/i18n";



describe("What the meta line shows while an Answer is written", () => {






  test("each phase is said in English and in Chinese", () => {
    expect(translate("en", "answer.phase.waiting-for-consent")).toBe(
      "Waiting for your permission to send",
    );
    expect(translate("en", "answer.phase.loading")).toBe("Loading the model…");
    expect(translate("en", "answer.phase.searching")).toBe("Searching your Documents…");
    expect(translate("en", "answer.phase.writing")).toBe("Writing…");
    expect(translate("zh-CN", "answer.phase.waiting-for-consent")).toBe("等待你允许发送");
    expect(translate("zh-CN", "answer.phase.loading")).toBe("正在加载模型…");
    expect(translate("zh-CN", "answer.phase.searching")).toBe("正在搜索你的文档…");
    expect(translate("zh-CN", "answer.phase.writing")).toBe("正在回答…");
  });
});
