import { describe, expect, test } from "vitest";
import {
  detectLanguage,
  detectLanguages,
  detectOwnLanguage,
  inDifferentLanguages,
  languageList,
} from "../../src/core/documents/textLanguage";

describe("The language a Document is written in", () => {
  test("Chinese, Japanese and Korean by their scripts, whatever Latin words they mix in", () => {
    expect(
      detectLanguage(
        "梯度下降法是一个一阶最优化算法，通常也称为最陡下降法。Haskell Curry 在1944年首先研究了该方法的收敛性。",
      ),
    ).toBe("Chinese");
    expect(
      detectLanguage("勾配降下法は、関数の最小値を探すための一次の反復最適化アルゴリズムです。"),
    ).toBe("Japanese");
    expect(
      detectLanguage("경사 하강법은 함수의 최솟값을 찾는 일차 반복 최적화 알고리즘이다."),
    ).toBe("Korean");
  });

  // protects=a Japanese text with few kana is Japanese and a Chinese one that quotes some is Chinese; fails_when=kana's share alone decides, so a Note of figures in Japanese takes Chinese fonts and language in Word.
  test("a short Japanese text of figures is Japanese, a Chinese one that quotes Japanese is Chinese", () => {
    for (const text of [
      "2025年度決算の概要",
      "売上高は4.2億円、営業利益は1.1億円。前年同期比12%増。",
      "四半期決算概要 売上高4.2億円 営業利益1.1億円 来期予想は据置",
    ])
      expect(detectLanguage(text), text).toBe("Japanese");
    for (const text of [
      "优の良品第三季度销售额",
      "品牌「きれい」進軍台灣市場，首年目標四千萬元。",
      "第一季度公司利益增加，主要是因为日本客户「かどや」的订单。",
      "本公司目前有三項重要工作正在進行。",
    ])
      expect(detectLanguage(text), text).toBe("Chinese");
  });

  test("Latin-script languages by their common words", () => {
    expect(
      detectLanguage(
        "The Transformer is the first transduction model relying entirely on self-attention to compute representations of its input and output.",
      ),
    ).toBe("English");
    expect(
      detectLanguage(
        "Le Transformer est le premier modèle qui repose entièrement sur l'attention pour calculer les représentations des entrées et des sorties.",
      ),
    ).toBe("French");
    expect(
      detectLanguage(
        "Der Transformer ist das erste Modell, das sich ganz auf die Aufmerksamkeit stützt und nicht auf Rekurrenz.",
      ),
    ).toBe("German");
    expect(
      detectLanguage(
        "El Transformer es el primer modelo que se basa por completo en la atención para calcular las representaciones de la entrada y la salida.",
      ),
    ).toBe("Spanish");
  });

  test("an English Document with a few Chinese terms is English", () => {
    expect(
      detectLanguage(
        "The report covers sustainable finance (可持续金融) and the goals the bank set for the decade, with the figures for each of its regions.",
      ),
    ).toBe("English");
  });

  test("too little to tell, or a script it doesn't name, is no language", () => {
    expect(detectLanguage("")).toBeNull();
    expect(detectLanguage("12 34 5.6 — 7 %")).toBeNull();
    expect(detectLanguage("Revenue Q3 EBITDA")).toBeNull();
    expect(detectLanguage("Привет, как дела? Это текст на русском языке.")).toBeNull();
  });

  test("languages are listed most common first, with how many Documents are in each", () => {
    expect(languageList(["English", "Chinese", "English", "English", "Chinese", "French"])).toEqual(
      [
        { language: "English", documents: 3 },
        { language: "Chinese", documents: 2 },
        { language: "French", documents: 1 },
      ],
    );
  });
});

describe("the languages a fair part of a text is in", () => {
  const EN = "The depots start in March and the setup fee is paid once for all of the vehicles. ";
  const ZH = "各个车场从三月开始上线，安装费用一次付清，所有车辆都包括在内，司机培训由我们负责。";
  const FR = "Les dépôts sont prêts pour le mois de mars et les frais sont dans une des factures. ";

  test.each([
    ["one language", EN.repeat(12), ["English"]],
    ["a call that changes halfway", EN.repeat(12) + ZH.repeat(12), ["Chinese", "English"]],
    ["a contract with each paragraph in both", `${EN}\n${ZH}\n`.repeat(10), ["Chinese", "English"]],
    ["two of the same script", FR.repeat(12) + EN.repeat(12), ["French", "English"]],
    ["a quotation in another", EN.repeat(24) + ZH, ["English"]],
    [
      "English names in a Chinese text",
      `${ZH}Halden Freight 的 RouteDesk 与 Bank of the West 对接。`.repeat(12),
      ["Chinese"],
    ],
    ["few words among figures", `The rate for 2026 is ${"4.5 ".repeat(300)}`, ["English"]],
    ["figures alone", "4.5 ".repeat(300), []],
  ])("%s", (_name, text, languages) => {
    expect(new Set(detectLanguages(text))).toEqual(new Set(languages));
  });
});

test("whether two texts are in different languages, a short one told by its script", () => {
  for (const [one, other, differ] of [
    ["集团收入为12.4亿美元。", "Sales came to $1.24 billion.", true],
    ["Sales came to $1.24 billion.", "营业收入 | 1,240", true],
    ["Sales came to $1.24 billion.", "Revenue | 1,240", false],
    ["The Shenzhen office of 华为 moved in May.", "The office is moved to the port.", false],
    ["Die Kosten der Lieferung sind nicht für das Jahr.", "The cost of the delivery is $4.", true],
    ["集团收入为12.4亿美元。", "1,240", false],
    [
      "Мы используем Microsoft Teams и Google Meet. Срок истекает завтра.",
      "Мы используем Microsoft Teams и Google Meet.",
      false,
    ],
    [
      "We use Microsoft Teams and Google Meet. The deadline is tomorrow.",
      "Мы используем Microsoft Teams и Google Meet. Срок истекает завтра.",
      true,
    ],
    [
      "We use Microsoft Teams and Google Meet.",
      "Мы используем Microsoft Teams и Google Meet.",
      true,
    ],
  ] as const)
    expect(inDifferentLanguages(one, other), `${one} / ${other}`).toBe(differ);
});

test("a text's own language is told without what it quotes or adds in brackets", () => {
  const english =
    "Clause 1 reads “本协议自2026年6月5日起生效，为期三年，双方应在到期前九十日内协商续约。” and the cap is EUR 25 million a year (供应商在每个合同年度的赔偿责任以250万欧元为限).";
  expect(detectLanguage(english)).toBe("Chinese");
  expect(detectOwnLanguage(english)).toBe("English");
  expect(
    detectOwnLanguage(
      "合同写明“The Buyer pays each invoice within 45 days of receiving it, and late payment bears interest at 4% a year above the base rate”。",
    ),
  ).toBe("Chinese");
  expect(detectOwnLanguage("“The Buyer pays for the goods and the freight to the yard.”")).toBe(
    "English",
  );
});
