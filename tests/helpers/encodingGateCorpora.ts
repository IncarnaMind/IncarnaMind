/**
 * Everyday corpora for calibrating and checking the encoding gate (#4032), built from everyday
 * prose, titles, CSVs, maths, units, names and lists — never from the app's interface strings.
 * Parameterised by `seed` so tuning uses one seed and final verification uses a held-out seed.
 */
import { JOYO_BY_FREQUENCY } from "../../src/core/documents/commonCharacters";
import { type CorpusFile, seeded } from "./encodingCorpora";
import { encodable, encode } from "./encodings";

export const TUNING_SEED = 403701;
export const HELDOUT_SEED = 403704;

const pickWith =
  (rng: () => number) =>
  <T>(list: readonly T[]): T =>
    list[Math.floor(rng() * list.length)] as T;

const utf8 = (text: string, bom = false): Uint8Array => {
  const body = new TextEncoder().encode(text);
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3);
  out[0] = 0xef;
  out[1] = 0xbb;
  out[2] = 0xbf;
  out.set(body, 3);
  return out;
};

const gbk = (text: string) => encode("gb18030", text);

export interface SeededCorpus {
  name: string;
  files: CorpusFile[];
  /** Every file in this corpus that main reads right must match main's text AND sureness. */
  b1?: boolean;
}

// ---------------------------------------------------------------------------
// B1: Everyday UTF-8 corpora

const ASCII_SENTENCES = [
  "The harbour berth schedule takes effect on Monday morning after inspection.",
  "All invoices for Q2 should be reconciled before the monthly close on Friday.",
  "Please attach the signed copy of the lease and confirm receipt by email.",
  "Field measurements were recorded at three stations along the eastern quay.",
  "The committee approved the updated maintenance budget without amendments.",
  "Shipping manifests must list container weight, origin port, and cargo class.",
  "Sensor readings are archived every fifteen minutes in plain text format.",
  "Reviewers noted two formatting inconsistencies in the appendix tables.",
];

export function utf8B1Corpora(seed: number): SeededCorpus[] {
  const rng = seeded(seed + 11);
  const pick = pickWith(rng);

  // 1. Units (μ, °, ±, ²)
  const unitLines = [
    () => `Cell value: ${10 + Math.floor(rng() * 90)} μg`,
    () => `Filter pore size: ${1 + Math.floor(rng() * 20)} μm`,
    () => `Water temperature: ${(12 + rng() * 18).toFixed(1)} °C ± 0.2 °C`,
    () => `Warehouse floor area: ${40 + Math.floor(rng() * 400)} m²`,
    () => `Pipette volume: ${5 + Math.floor(rng() * 50)} μL at 20 °C`,
    () => `Resistance: ${10 + Math.floor(rng() * 90)} Ω (±5%)`,
    () => `Tank capacity: ${(2 + rng() * 10).toFixed(1)} m³, pressure ±0.5 bar`,
  ];
  const units: CorpusFile[] = Array.from({ length: 200 }, (_, i) => {
    const text = `${pick(unitLines)()}\n`;
    return { bytes: utf8(text, i % 5 === 0), text };
  });

  // 2. Greek in maths with ϵ
  const mathLines = [
    () => `ϵ > 0 implies δ > 0`,
    () => `For every ϵ > 0, choose δ = ϵ / ${2 + Math.floor(rng() * 8)} so |f(x) - L| < ϵ.`,
    () => `Let α = ${(rng() * 3).toFixed(2)}, β = ${(rng() * 3).toFixed(2)}, and ϵ = 1e-4.`,
    () => `Given λ > 0 and σ² = ${(0.5 + rng() * 2).toFixed(2)}, bound the error by ϵ.`,
    () => `Convergence holds whenever |x_n - x| < ϵ for all n > N(ϵ, δ).`,
  ];
  const maths: CorpusFile[] = Array.from({ length: 200 }, (_, i) => {
    const text = `${pick(mathLines)()}\n`;
    return { bytes: utf8(text, i % 5 === 0), text };
  });

  // 3. Pinyin with tone marks (especially third tones)
  const pinyinWords = [
    "nǐ",
    "hǎo",
    "wǒ",
    "men",
    "Běijīng",
    "Shànghǎi",
    "lǚyóu",
    "xiǎo",
    "yǔyán",
    "shuǐ",
    "guǒ",
    "mǎi",
    "zhǔnbèi",
    "kǎoshì",
    "lǎoshī",
    "xuéxí",
    "pīnyīn",
    "fǎngwèn",
    "gǎnxiè",
    "bǎogào",
    "wǎnshàng",
    "qǐng",
    "yǒu",
    "diǎn",
  ];
  const pinyin: CorpusFile[] = Array.from({ length: 300 }, (_, i) => {
    const count = 3 + Math.floor(rng() * 6);
    const text = `${Array.from({ length: count }, () => pick(pinyinWords)).join(" ")}.\n`;
    return { bytes: utf8(text, i % 6 === 0), text };
  });

  // 4. Russian with м²
  const ruRooms = ["Квартира", "Офис", "Склад", "Зал", "Комната", "Терраса", "Участок", "Магазин"];
  const ruCities = ["Москва", "Казань", "Пермь", "Самара", "Тверь", "Омск", "Сочи", "Томск"];
  const russianM2: CorpusFile[] = Array.from({ length: 300 }, (_, i) => {
    const area = (12 + rng() * 140).toFixed(1).replace(".", ",");
    const text = `${pick(ruRooms)} (${pick(ruCities)}): площадь ${area} м².\n`;
    return { bytes: utf8(text, i % 6 === 0), text };
  });

  // 5. Emoji with VS16 beside Latin-1 letters
  const latin1Words = [
    "Café",
    "Über",
    "Résumé",
    "Año",
    "Größe",
    "Hôtel",
    "Crème",
    "Naïve",
    "München",
    "São",
    "Zürich",
    "Équipe",
  ];
  const vs16Emojis = ["☕️", "❤️", "✏️", "☀️", "⚠️", "✈️", "☑️", "ℹ️", "✂️", "✉️"];
  const emojiVs16: CorpusFile[] = Array.from({ length: 300 }, (_, i) => {
    const text = `${pick(latin1Words)} ${pick(vs16Emojis)} ${pick(latin1Words)}\n`;
    return { bytes: utf8(text, i % 6 === 0), text };
  });

  // 6. Spanish ¿É, IPA, ə, Hebrew with niqqud, keycaps, okina ʻ
  const mixedScripts = [
    () => `¿Éste es el borrador final del contrato?`,
    () => `¿Él vendrá a la reunión de mañana? ¡Órale!`,
    () => `Pronunciation: [ˈhɑːbə] and /ˈtærɪf/ with schwa ə, ʃ, ŋ, θ.`,
    () => `Hawaiʻi, Oʻahu, Kauaʻi — ʻōlelo Hawaiʻi archive notes.`,
    () => `שָׁלוֹם עוֹלָם — בֹּקֶר טוֹב וְתוֹדָה רַבָּה.`,
    () => `1️⃣ Check tariffs\n2️⃣ Confirm Café invoice\n3️⃣ Archive signed copy`,
    () => `IPA note: /ˈbɜːθ/ vs /ˈbɑːθ/, unstressed vowel ə in English.`,
    () => `Hawaiʻi berth fee: 45 € per night, 1️⃣ inner basin, 2️⃣ outer quay.`,
  ];
  const specialUtf8: CorpusFile[] = Array.from({ length: 300 }, (_, i) => {
    const text = `${pick(mixedScripts)()}\n`;
    return { bytes: utf8(text, i % 6 === 0), text };
  });

  // 7. One two-byte UTF-8 letter in a long ASCII file
  const twoByteChars = ["é", "μ", "ϵ", "ö", "°", "α", "ñ", "ß", "£", "ü", "ç", "δ"];
  const longAsciiOneTwoByte: CorpusFile[] = Array.from({ length: 200 }, (_, i) => {
    const before = Array.from({ length: 4 + Math.floor(rng() * 6) }, () =>
      pick(ASCII_SENTENCES),
    ).join(" ");
    const after = Array.from({ length: 3 + Math.floor(rng() * 5) }, () =>
      pick(ASCII_SENTENCES),
    ).join(" ");
    const text = `${before} Note (${pick(twoByteChars)}): ${after}\n`;
    return { bytes: utf8(text, i % 5 === 0), text };
  });

  return [
    { name: "B1 UTF-8 units (μ, °, ±, ²)", files: units, b1: true },
    { name: "B1 UTF-8 Greek in maths (ϵ, δ)", files: maths, b1: true },
    { name: "B1 UTF-8 pinyin with tones", files: pinyin, b1: true },
    { name: "B1 UTF-8 Russian with м²", files: russianM2, b1: true },
    { name: "B1 UTF-8 emoji+VS16 beside Latin-1", files: emojiVs16, b1: true },
    { name: "B1 UTF-8 ¿É / IPA / ə / Hebrew / keycaps / ʻ", files: specialUtf8, b1: true },
    { name: "B1 UTF-8 one 2-byte char in long ASCII", files: longAsciiOneTwoByte, b1: true },
  ];
}

// ---------------------------------------------------------------------------
// B1: Everyday GBK corpora (5,800 files, not interface strings)

const GBK_WORDS = [
  "网络覆盖",
  "篮球",
  "报告",
  "预算",
  "合同",
  "发票",
  "日程",
  "清单",
  "汇总",
  "报价",
  "账单",
  "库存",
  "绩效",
  "审批",
  "通知",
  "会议",
  "客户",
  "供应",
  "物流",
  "成本",
  "利润",
  "营收",
  "税率",
  "汇率",
  "港口",
  "泊位",
  "船期",
  "货柜",
  "提单",
  "报关",
  "海运",
  "仓储",
  "财务",
  "研发",
  "运维",
  "测试",
  "部署",
  "需求",
  "方案",
  "评审",
  "验收",
  "排期",
  "风控",
  "合规",
  "审计",
  "法务",
  "人事",
  "招聘",
  "培训",
  "耳机",
  "房租",
  "机票",
  "水电",
  "物业",
  "差旅",
  "报销",
  "回款",
  "订单",
  "渠道",
  "市场",
  "销售",
  "推广",
  "品牌",
  "产品",
  "设计",
  "交互",
  "数据",
  "指标",
  "看板",
  "周报",
  "月报",
  "季报",
  "年报",
  "纪要",
  "备忘",
  "手册",
  "规范",
  "流程",
  "制度",
  "条例",
  "协议",
  "条款",
  "附件",
  "明细",
  "台账",
  "凭证",
  "对账",
  "结算",
  "付款",
  "收款",
];

const GBK_SIX_TITLES = [
  "第三季度报告",
  "年度销售汇总",
  "客户满意度表",
  "网络覆盖方案",
  "海运运费清单",
  "新产品发布会",
  "供应链优化案",
  "员工考核制度",
  "项目进度跟踪",
  "财务对账明细",
  "仓储库存盘点",
  "设备采购计划",
  "市场调研纪要",
  "合同审批流程",
  "运营成本分析",
  "海外渠道拓展",
  "研发测试排期",
  "港口泊位安排",
  "年度预算草案",
  "合规审计清单",
];

const GBK_REGIONS = [
  "华东",
  "华南",
  "华北",
  "西南",
  "西北",
  "东北",
  "长三角",
  "珠三角",
  "京津冀",
  "海外",
];
const GBK_TAGS = [
  "Q1",
  "Q2",
  "Q3",
  "Q4",
  "5G",
  "API",
  "SQL",
  "CSV",
  "PDF",
  "ERP",
  "CRM",
  "KPI",
  "SKU",
  "SaaS",
];

const GBK_RARE_NAMES = [
  "王喆",
  "李堃",
  "张玥",
  "朱镕",
  "陈昇",
  "周祎",
  "孙婕",
  "郭璐",
  "林歆",
  "龚明",
  "闫静",
  "樊磊",
  "翟敏",
  "覃涛",
  "谌宇",
  "缪婷",
  "靳华",
  "滕飞",
  "殷洁",
];

const GBK_RARE_PLACES = [
  "泸沽湖",
  "滇池",
  "盱眙",
  "歙县",
  "亳州",
  "衢州",
  "漯河",
  "滕州",
  "邛崃",
  "郫都",
  "丽江",
  "大理",
  "黄山",
  "芜湖",
];

const GB2312_CYRILLIC = ["Прив", "Привет", "Москва", "Текст", "Сумма", "Отчет", "Данные", "Пример"];
const GB2312_GREEK = ["α", "β", "γ", "δ", "ε", "λ", "μ", "π", "σ", "ω", "Δ", "Ω", "Σ"];
const GBK_KANA_BRANDS = [
  "索尼（ソニー）",
  "松下（パナソニック）",
  "拉面（ラーメン）",
  "电视（テレビ）",
  "动漫（アニメ）",
  "咖啡（コーヒー）",
  "游戏（ゲーム）",
];

export function gbkB1Corpora(seed: number): SeededCorpus[] {
  const rng = seeded(seed + 23);
  const pick = pickWith(rng);

  const singleWords: CorpusFile[] = Array.from({ length: 1000 }, (_, i) => {
    const text = `${GBK_WORDS[i % GBK_WORDS.length] as string}${i % 3 === 0 ? "" : "\n"}`;
    return { bytes: gbk(text), text };
  });

  const twoWords: CorpusFile[] = Array.from({ length: 1000 }, () => {
    const sep = rng() < 0.5 ? " " : "";
    const text = `${pick(GBK_WORDS)}${sep}${pick(GBK_WORDS)}\n`;
    return { bytes: gbk(text), text };
  });

  const sixHanTitles: CorpusFile[] = Array.from({ length: 800 }, (_, i) => {
    const base =
      i < GBK_SIX_TITLES.length
        ? (GBK_SIX_TITLES[i] as string)
        : (() => {
            let s = "";
            while ([...s].length < 6) s += pick(GBK_WORDS);
            return [...s].slice(0, 6).join("");
          })();
    const text = `${base}\n`;
    return { bytes: gbk(text), text };
  });

  const lines7to13: CorpusFile[] = Array.from({ length: 1000 }, (_, i) => {
    const templates = [
      () =>
        `2026年${pick(GBK_TAGS)}${pick(GBK_REGIONS)}、${pick(GBK_REGIONS)}${pick(GBK_WORDS)}增长${(3 + rng() * 35).toFixed(1)}%\n`,
      () =>
        `海、滇池、泸沽${1 + Math.floor(rng() * 7)}日游${pick(GBK_WORDS)}${1200 + Math.floor(rng() * 5000)}元\n`,
      () =>
        `${pick(GBK_TAGS)}${pick(GBK_WORDS)}覆盖率达${(70 + rng() * 29).toFixed(1)}%，含A、B区\n`,
      () =>
        `${pick(GBK_WORDS)}、${pick(GBK_WORDS)}与${pick(GBK_WORDS)}合计${10 + Math.floor(rng() * 900)}笔（${pick(GBK_TAGS)}）\n`,
    ];
    const text = (templates[i % templates.length] as () => string)();
    return { bytes: gbk(text), text };
  });

  const priceLines: CorpusFile[] = Array.from({ length: 400 }, () => {
    const amount = (10 + rng() * 9990).toFixed(2);
    const text = `${pick(GBK_WORDS)}：￥${amount}\n`;
    return { bytes: gbk(text), text };
  });

  const cyrillicGreek: CorpusFile[] = Array.from({ length: 400 }, (_, i) => {
    const text =
      i % 2 === 0
        ? `俄语${pick(GB2312_CYRILLIC)}${i % 4 === 0 ? "" : `与${pick(GBK_WORDS)}对照`}\n`
        : `参数${pick(GB2312_GREEK)}和${pick(GB2312_GREEK)}的${pick(GBK_WORDS)}为${(0.1 + rng() * 9).toFixed(2)}\n`;
    return { bytes: gbk(text), text };
  });

  const rareNamesPlaces: CorpusFile[] = Array.from({ length: 400 }, (_, i) => {
    const templates = [
      () => `${pick(GBK_RARE_NAMES)}的${pick(GBK_WORDS)}\n`,
      () =>
        `${pick(GBK_RARE_NAMES)}和${pick(GBK_RARE_NAMES)}负责${pick(GBK_RARE_PLACES)}、${pick(GBK_RARE_PLACES)}的${pick(GBK_WORDS)}。\n`,
      () => `行程：${pick(GBK_RARE_PLACES)}、${pick(GBK_RARE_PLACES)}、${pick(GBK_RARE_PLACES)}\n`,
      () =>
        `联系人：${pick(GBK_RARE_NAMES)}、${pick(GBK_RARE_NAMES)}、${pick(GBK_RARE_NAMES)}（${pick(GBK_WORDS)}）\n`,
      () =>
        `${pick(GBK_RARE_NAMES)}与${pick(GBK_RARE_NAMES)}将于周五前往${pick(GBK_RARE_PLACES)}参加${pick(GBK_WORDS)}会议，并在下周提交总结报告。\n`,
    ];
    const text = (templates[i % templates.length] as () => string)();
    return { bytes: gbk(text), text };
  });

  const lists: CorpusFile[] = Array.from({ length: 400 }, (_, i) => {
    const n = 3 + Math.floor(rng() * 4);
    const rows = Array.from({ length: n }, (_, k) =>
      i % 2 === 0
        ? `- ${pick(GBK_WORDS)}：${pick(GBK_WORDS)}`
        : `${k + 1}. 核对${pick(GBK_WORDS)}与${pick(GBK_WORDS)}`,
    );
    const text = `${rows.join("\n")}\n`;
    return { bytes: gbk(text), text };
  });

  const withKana: CorpusFile[] = Array.from({ length: 400 }, () => {
    const text = `${pick(GBK_KANA_BRANDS)}的${pick(GBK_WORDS)}和${pick(GBK_WORDS)}\n`;
    return { bytes: gbk(text), text };
  });

  return [
    { name: "B1 GBK single words", files: singleWords, b1: true },
    { name: "B1 GBK two words", files: twoWords, b1: true },
    { name: "B1 GBK six-Han titles", files: sixHanTitles, b1: true },
    { name: "B1 GBK 7–13 Han with digits/Latin/%/、", files: lines7to13, b1: true },
    { name: "B1 GBK word：￥price", files: priceLines, b1: true },
    { name: "B1 GBK GB2312 Cyrillic & Greek", files: cyrillicGreek, b1: true },
    { name: "B1 GBK rare surnames & place names", files: rareNamesPlaces, b1: true },
    { name: "B1 GBK lists", files: lists, b1: true },
    { name: "B1 GBK with kana", files: withKana, b1: true },
  ];
}

// ---------------------------------------------------------------------------
// B1: Windows-1252 CSV with one € and long ASCII with one accented name

export function win1252B1Corpora(seed: number): SeededCorpus[] {
  const rng = seeded(seed + 37);
  const pick = pickWith(rng);
  const items = ["Berth", "Water", "Power", "Crane", "Mooring", "Fuel", "Pass", "Storage"];
  const csvEuro: CorpusFile[] = Array.from({ length: 200 }, () => {
    const rows = [
      "item,qty,total",
      `${pick(items)},${1 + Math.floor(rng() * 5)},${(15 + rng() * 200).toFixed(2)} €`,
      `${pick(items)},${1 + Math.floor(rng() * 5)},${(15 + rng() * 200).toFixed(2)}`,
    ];
    const text = `${rows.join("\n")}\n`;
    return { bytes: encode("windows-1252", text), text };
  });

  const accentedNames = [
    "René",
    "Hélène",
    "Müller",
    "García",
    "François",
    "Björn",
    "Noël",
    "Jürgen",
    "José",
    "Zoé",
  ];
  const longAsciiOneName: CorpusFile[] = Array.from({ length: 200 }, () => {
    const before = Array.from({ length: 4 + Math.floor(rng() * 5) }, () =>
      pick(ASCII_SENTENCES),
    ).join(" ");
    const after = Array.from({ length: 3 + Math.floor(rng() * 5) }, () =>
      pick(ASCII_SENTENCES),
    ).join(" ");
    const text = `${before} Prepared by ${pick(accentedNames)}. ${after}\n`;
    return { bytes: encode("windows-1252", text), text };
  });

  return [
    { name: "B1 1252 CSV with one €", files: csvEuro, b1: true },
    { name: "B1 1252 long ASCII with one accented name", files: longAsciiOneName, b1: true },
  ];
}

// ---------------------------------------------------------------------------
// B2 & B3: Non-main encodings & probe corpora

const BIG5_CLAUSES = [
  "本公司董事會於三月十日通過第一季財務報告",
  "營業收入較去年同期增加百分之十二",
  "請確認PPT寄件內容與PDF檔案版本是否一致",
  "新產品在海外市場獲得良好的客戶回饋",
  "系統整合團隊預計下週完成API介面測試",
  "財務部將於週五前寄出本月報銷單與發票明細",
  "專案計畫書已更新並上傳至共享資料夾",
  "品質檢驗報告顯示各項指標均符合規範",
  "請在CSV資料表補齊供應商編號與交貨日期",
  "會議紀錄已發送給所有與會主管審閱",
];

const JA_PROSE_CLAUSES = [
  "当社の第三四半期の売上は前年同期比で十二パーセント増加しました。",
  "明日の午後三時から会議室で打ち合わせがあります。",
  "請求書を送りましたので金曜日までにご確認ください。",
  "新製品の販売が好調で顧客満足度も向上しています。",
  "先週のPDF資料とCSVデータを持ってきてください。",
  "今後は販売チャネルを強化し主要都市への展開を進める予定です。",
  "担当者から折り返し連絡がありますので少々お待ちください。",
];

const JA_SHORT_KANA = [
  "会議の議事録",
  "売上の報告です",
  "明日の予定です",
  "先週のデータ確認",
  "確認しました",
  "よろしくお願いします",
  "請求書を送ります",
  "午前十時から開始",
  "資料を添付します",
  "担当者へ連絡済み",
  "予算の見直し案",
  "見積りの送付",
];

const SJIS_HALF_KANA = [
  "ﾃｽﾄ ﾃﾞｰﾀ ｶｸﾆﾝ",
  "ｶﾀｶﾅ ﾆｭｳﾘｮｸ ｼｽﾃﾑ",
  "ｺﾝﾋﾟｭｰﾀ ｼｮﾘ ｹｯｶ",
  "ﾗｰﾒﾝ ﾒﾆｭｰ ｶｶｸ",
  "ﾒｰﾙ ｻｰﾊﾞｰ ｾｯﾃｲ",
  "ｸﾗｳﾄﾞ ﾌｧｲﾙ ﾎｿﾞﾝ",
];

const KO_SHORT = [
  "회의록",
  "매출 보고서",
  "직원 안내서",
  "청구서 확인",
  "내일 오후 회의",
  "지난주 자료",
  "운영 비용",
  "고객 만족도",
];

const KO_PROSE = [
  "이번 분기 회사 전체 매출은 작년 같은 기간보다 십이 퍼센트 증가했습니다.",
  "내일 오후 세 시에 회의가 있으니 지난주 자료를 가져오세요.",
  "청구서를 보냈으니 금요일까지 확인해 주시기 바랍니다.",
  "앞으로 판매 채널을 강화하고 운영 비용을 줄일 계획입니다.",
  "신제품 판매가 호조를 보이며 고객 만족도도 크게 높아졌습니다.",
];

/** Minimal ISO-8859-15 encoder for the Latin-9 specific characters (€, œ, Œ, Š, š, Ž, ž, Ÿ) + Latin-1. */
function encodeIso885915(text: string): Uint8Array {
  const MAP: Readonly<Record<string, number>> = {
    "€": 0xa4,
    Š: 0xa6,
    š: 0xa8,
    Ž: 0xb4,
    ž: 0xb8,
    Œ: 0xbc,
    œ: 0xbd,
    Ÿ: 0xbe,
  };
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const mapped = MAP[ch];
    if (mapped !== undefined) out[i] = mapped;
    else out[i] = ch.charCodeAt(0) & 0xff;
  }
  return out;
}

const ISO885915_SENTENCES = [
  "Le cœur du projet coûte 450 € par mois.",
  "Une œuvre remarquable présentée à Noël pour 120 €.",
  "Les sœurs ont réglé la facture de 85 € à l'hôtel.",
  "Le tarif du café crème est fixé à 3,50 € en été.",
  "Škoda et Žilina figurent dans le rapport européen (320 €).",
  "Le vœu du comité est de réduire le budget à 980 €.",
];

export function probeEncodingsCorpora(seed: number): SeededCorpus[] {
  const rng = seeded(seed + 53);
  const pick = pickWith(rng);

  const big5Prose: CorpusFile[] = Array.from({ length: 300 }, () => {
    const text = `${pick(BIG5_CLAUSES)}，${pick(BIG5_CLAUSES)}。\n`;
    return { bytes: encode("big5", text), text };
  });

  const sjisProse: CorpusFile[] = Array.from({ length: 300 }, () => {
    const text = `${pick(JA_PROSE_CLAUSES)}${pick(JA_PROSE_CLAUSES)}\n`;
    return { bytes: encode("shift_jis", text), text };
  });

  const sjisHalfKana: CorpusFile[] = Array.from({ length: 200 }, () => {
    const text = `${pick(SJIS_HALF_KANA)} ${pick(SJIS_HALF_KANA)}\n`;
    return { bytes: encode("shift_jis", text), text };
  });

  const eucJpShortKana: CorpusFile[] = Array.from({ length: 300 }, () => {
    const text = `${pick(JA_SHORT_KANA)}\n`;
    return { bytes: encode("euc-jp", text), text };
  });

  const eucJpProse: CorpusFile[] = Array.from({ length: 300 }, () => {
    const text = `${pick(JA_PROSE_CLAUSES)}${pick(JA_PROSE_CLAUSES)}\n`;
    return { bytes: encode("euc-jp", text), text };
  });

  const commonJoyo = [...JOYO_BY_FREQUENCY]
    .slice(0, 1500)
    .filter((kanji) => encodable("euc-jp", kanji));
  const kanjiLen = (len: number): CorpusFile[] =>
    Array.from({ length: 200 }, () => {
      const text = `${Array.from({ length: len }, () => pick(commonJoyo)).join("")}\n`;
      return { bytes: encode("euc-jp", text), text };
    });

  const eucKrShort: CorpusFile[] = Array.from({ length: 200 }, () => {
    const text = `${pick(KO_SHORT)}\n`;
    return { bytes: encode("euc-kr", text), text };
  });

  const eucKrProse: CorpusFile[] = Array.from({ length: 300 }, () => {
    const text = `${pick(KO_PROSE)} ${pick(KO_PROSE)}\n`;
    return { bytes: encode("euc-kr", text), text };
  });

  const iso885915: CorpusFile[] = Array.from({ length: 200 }, () => {
    const text = `${pick(ISO885915_SENTENCES)} ${pick(ISO885915_SENTENCES)}\n`;
    return { bytes: encodeIso885915(text), text };
  });

  return [
    { name: "Big5 prose (with English acronyms)", files: big5Prose },
    { name: "Shift-JIS prose", files: sjisProse },
    { name: "Shift-JIS half-width katakana", files: sjisHalfKana },
    { name: "EUC-JP short with kana", files: eucJpShortKana },
    { name: "EUC-JP prose", files: eucJpProse },
    { name: "EUC-JP kanji only (3)", files: kanjiLen(3) },
    { name: "EUC-JP kanji only (4)", files: kanjiLen(4) },
    { name: "EUC-JP kanji only (8)", files: kanjiLen(8) },
    { name: "EUC-JP kanji only (15)", files: kanjiLen(15) },
    { name: "EUC-KR short", files: eucKrShort },
    { name: "EUC-KR prose", files: eucKrProse },
    { name: "ISO-8859-15", files: iso885915 },
  ];
}
