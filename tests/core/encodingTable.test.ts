/**
 * How text files in each encoding read (#4032), measured over files built here: a title line, a
 * two-line note, a CSV with one-word headers of 2, 5 and 20 rows, and a paragraph. Each file
 * reads right and sure, right and flagged, wrong and flagged, wrong and sure, or is refused.
 * Wrong and sure, and refused, never happen; the table is printed for the pull request.
 */
import { describe, expect, test } from "vitest";
import { decodeDefaultOrder, readText } from "../../src/core/documents/decode";
import { zhCN } from "../../src/shared/i18n/zh-CN";
import {
  type CorpusFile,
  controlDelimited,
  gbkWithKana,
  hanBetweenLatin,
  kanjiOnly,
  oneByteFiles,
  readRightBefore,
  SINGLE_BYTE_WORDS,
  singleByteWords,
  twoCharacterGbkValidUtf8,
  utf8WithOneBadByte,
} from "../helpers/encodingCorpora";
import {
  everydayEdgeCorpora,
  everydayGbkCorpora,
  everydayUtf8Corpora,
  everydayWin1252Corpora,
  HELDOUT_SEED,
  probeEncodingsCorpora,
} from "../helpers/encodingGateCorpora";
import { encodable, encode, utf16 } from "../helpers/encodings";

interface Language {
  titles: string[];
  notes: string[];
  header: string;
  /** One row's cells, for row `index`. */
  row: (index: number) => string[];
  separator?: string;
  paragraphs: string[];
}

const pick = <T>(list: T[], index: number): T => list[index % list.length] as T;

const CHINESE: Language = {
  titles: ["第三季度销售报告", "会议纪要", "员工手册", "年度预算", "项目计划书"],
  notes: [
    "明天下午三点开会，请准时参加。\n记得带上上周的数据。",
    "报销单已经提交。\n财务部会在周五前处理。",
    "合同第二稿已发给客户。\n他们下周一回复。",
  ],
  header: "姓名,部门,金额,日期",
  row: (index) => [
    pick(["张伟", "王芳", "李娜", "刘洋", "陈静", "杨帆", "赵磊", "黄丽", "周杰", "吴敏"], index),
    pick(["销售部", "财务部", "人事部", "技术部", "市场部"], index),
    String(1200 + index * 37),
    `2026-01-${String(1 + index).padStart(2, "0")}`,
  ],
  paragraphs: [
    "本季度公司整体销售额同比增长百分之十二，其中华东地区贡献最大。新产品线在上市后的三个月内获得了良好的市场反馈，客户满意度明显提升。下一阶段，我们将继续加强渠道建设，控制运营成本，并在年底前完成全国主要城市的布局。",
    "会议决定把发布时间推迟两周。测试团队需要更多时间检查导出功能，文档也要同步更新。请各位在周五之前把意见发给项目经理。",
  ],
};

const CHINESE_KANA: Language = {
  titles: [
    "找不到麦克风。（テレビ）",
    "根据你的文档计算得出（アニメ）",
    "索尼（ソニー）新品发布会",
  ],
  notes: [
    "索尼（ソニー）的新耳机下周发布。\n价格还没有公布。",
    "这家店的拉面（ラーメン）很好吃。\n周末人很多。",
  ],
  header: "品牌,型号,价格",
  row: (index) => [
    pick(["ソニー", "パナソニック", "シャープ", "キヤノン"], index),
    `M-${100 + index}`,
    String(2999 + index * 100),
  ],
  paragraphs: [
    "这家日本餐厅的招牌菜是拉面（ラーメン），汤底浓郁，面条筋道。店里还卖一种叫“おにぎり”的饭团，很多上班族会在午饭时间排队购买。",
  ],
};

const CHINESE_NAMES: Language = {
  titles: ["王喆的简历", "李堃工作总结", "朱镕基讲话选编"],
  notes: ["李堃和张玥明天到。\n请陈昇安排会议室。", "刘昊然的报告已收到。\n周祎负责审核。"],
  header: "姓名,职位,城市",
  row: (index) => [
    pick(["王喆", "李堃", "张玥", "陈昇", "刘昊然", "周祎", "孙婕", "郭璐", "林歆", "朱镕"], index),
    pick(["经理", "工程师", "设计师", "顾问"], index),
    pick(["北京", "上海", "杭州", "深圳"], index),
  ],
  paragraphs: [
    "王喆和李堃是大学同学，毕业后一起去了杭州。张玥后来也加入了他们的团队，三个人用两年时间做出了第一款产品。",
  ],
};

const TRADITIONAL: Language = {
  titles: ["第三季銷售報告", "會議紀錄", "員工手冊", "年度預算", "專案計畫書"],
  notes: [
    "明天下午三點開會，請準時參加。\n記得帶上上週的資料。",
    "報銷單已經送出。\n會計部會在週五前處理。",
  ],
  header: "姓名,部門,金額,日期",
  row: (index) => [
    pick(["陳志明", "林美玲", "黃建國", "張淑芬", "李家豪"], index),
    pick(["業務部", "會計部", "人事部", "技術部"], index),
    String(1200 + index * 37),
    `2026/01/${String(1 + index).padStart(2, "0")}`,
  ],
  paragraphs: [
    "本公司董事會於民國一一五年三月十日通過年度財務報告。營業收入較去年同期增加百分之十二，主要來自海外市場。下一階段將持續加強通路建設，並控制營運成本。",
  ],
};

const JAPANESE: Language = {
  titles: ["第三四半期の売上報告", "会議の議事録", "社員ハンドブック"],
  notes: [
    "明日の午後三時から会議があります。\n先週のデータを持ってきてください。",
    "請求書を送りました。\n金曜日までにご確認ください。",
  ],
  header: "氏名,部署,金額,備考",
  row: (index) => [
    pick(["山田太郎", "佐藤花子", "鈴木一郎", "高橋美咲", "田中健太"], index),
    pick(["営業部", "経理部", "人事部", "開発部"], index),
    String(12000 + index * 370),
    pick(["確認済み", "未払い", "なし", "要確認"], index),
  ],
  paragraphs: [
    "当社の第三四半期の売上は前年同期比で十二パーセント増加しました。特に関東地域での新製品の販売が好調で、顧客満足度も向上しています。今後は販売チャネルを強化し、年末までに主要都市への展開を完了する予定です。",
  ],
};

const KANJI_ONLY: Language = {
  titles: ["株式会社山田商事営業部", "山田太郎", "年度予算案", "社員名簿", "東京都千代田区"],
  notes: ["本日休業\n営業時間変更", "会議室予約\n午後三時開始"],
  header: "氏名,部署,金額,日付",
  row: (index) => [
    pick(["山田太郎", "佐藤花子", "鈴木一郎", "高橋美咲", "田中健太"], index),
    pick(["営業部", "経理部", "人事部", "開発部"], index),
    String(12000 + index * 370),
    `2026/01/${String(1 + index).padStart(2, "0")}`,
  ],
  paragraphs: [
    "株式会社山田商事\n営業部長　山田太郎\n東京都港区芝公園一丁目\n電話番号　〇三　一二三四",
  ],
};

const KOREAN: Language = {
  titles: ["회의록", "3분기 매출 보고서", "직원 안내서"],
  notes: [
    "내일 오후 세 시에 회의가 있습니다.\n지난주 자료를 가져오세요.",
    "청구서를 보냈습니다.\n금요일까지 확인해 주세요.",
  ],
  header: "이름,부서,금액,날짜",
  row: (index) => [
    pick(["김민수", "이지은", "박서준", "최유진", "정하늘"], index),
    pick(["영업부", "재무부", "인사부", "개발부"], index),
    String(12000 + index * 370),
    `2026-01-${String(1 + index).padStart(2, "0")}`,
  ],
  paragraphs: [
    "이번 분기 회사 전체 매출은 작년 같은 기간보다 십이 퍼센트 증가했습니다. 특히 수도권 지역에서 신제품 판매가 좋았고 고객 만족도도 높아졌습니다. 앞으로 판매 채널을 강화하고 운영 비용을 줄일 계획입니다.",
  ],
};

const latin = (
  titles: string[],
  notes: string[],
  header: string,
  cells: string[][],
  paragraphs: string[],
): Language => ({
  titles,
  notes,
  header,
  separator: ";",
  row: (index) => cells.map((column) => pick(column, index)),
  paragraphs,
});

const FRENCH = latin(
  ["Réunion du comité de direction", "Compte rendu de la séance"],
  [
    "Le café est prêt.\nÀ demain, Hélène.",
    "La réunion est reportée à jeudi.\nMerci de prévenir l’équipe.",
  ],
  "Nom;Prénom;Ville;Âge",
  [
    ["Dupont", "Lefèvre", "Mercier", "Girard"],
    ["Élodie", "Jérôme", "Agnès", "François"],
    ["Besançon", "Orléans", "Nîmes", "Paris"],
    ["34", "41", "28", "52"],
  ],
  [
    "Le café de la gare ouvre à sept heures. La réunion est prévue à l’hôtel de ville, côté rue, et les élèves y présenteront leurs travaux de l’année. Nous espérons vous y voir nombreux.",
  ],
);

const GERMAN = latin(
  ["Größenübersicht", "Prüfungsergebnisse März"],
  [
    "Bitte schließen Sie die Tür.\nDanke für Ihre Mühe.",
    "Die Größe passt.\nÜbermorgen früh geht es los.",
  ],
  "Name;Größe;Gewicht",
  [
    ["Anna", "Bernd", "Jürgen", "Sören"],
    ["170", "182", "175", "168"],
    ["60", "80", "72", "65"],
  ],
  [
    "Die Größe des Raums ist für zwölf Personen geeignet. Übermorgen früh beginnt die Prüfung, und die Ergebnisse werden in der nächsten Woche veröffentlicht. Bitte bringen Sie Ihren Ausweis mit.",
  ],
);

const PORTUGUESE = latin(
  ["Descrição do produto", "Relatório de vendas"],
  [
    "A reunião começa às três.\nObrigado pela atenção.",
    "O pagamento já foi feito.\nAté amanhã, João.",
  ],
  "Descrição;Preço;Quantidade",
  [
    ["Café", "Pão de queijo", "Açúcar", "Feijão"],
    ["2,50", "4,00", "1,20", "6,30"],
    ["3", "2", "5", "1"],
  ],
  [
    "A reunião de amanhã começa às três horas. Vamos discutir a situação das vendas e as informações do relatório anual. Não se esqueça de trazer a descrição dos produtos e os preços atualizados.",
  ],
);

const SPANISH = latin(
  ["Información del año", "Informe de gestión"],
  [
    "La reunión es mañana.\nGracias por tu atención.",
    "El señor Muñoz llegó.\n¿Puedes avisar a María?",
  ],
  "Año;Señor;Ciudad",
  [
    ["2024", "2025", "2026"],
    ["Muñoz", "Peña", "Núñez", "Ibáñez"],
    ["León", "Cádiz", "Málaga", "Bilbao"],
  ],
  [
    "La reunión de mañana empezará a las tres. Hablaremos de la situación de las ventas y de la información del informe anual. Por favor, traed la descripción de los productos y los precios actualizados.",
  ],
);

const SWEDISH = latin(
  ["Försäljningsrapport för året", "Mötesanteckningar"],
  ["Mötet börjar klockan tre.\nTack för hjälpen.", "Fakturan är skickad.\nHör av dig på fredag."],
  "Färg;Storlek;Pris",
  [
    ["Röd", "Blå", "Grön", "Gul"],
    ["Liten", "Stor", "Mellan"],
    ["120", "95", "210"],
  ],
  [
    "Mötet i morgon börjar klockan tre. Vi går igenom försäljningen och årsrapporten, och alla får möjlighet att ställa frågor. Ta gärna med beskrivningen av produkterna och de nya priserna.",
  ],
);

const PAIRED_ACCENTS = latin(
  ["Größe", "Descrição", "Conceição", "Informações", "Außenstelle", "Straße", "Bebé"],
  ["Name;Größe;Gewicht\nAnna;170;60", "Descrição;Preço\nCafé;2,50"],
  "Name;Größe;Gewicht",
  [
    ["Anna", "Bernd", "Jörg", "Gößl"],
    ["170", "182", "175"],
    ["60", "80", "72"],
  ],
  ["Informações sobre a Conceição: a descrição está na página três, e a ação começa às duas."],
);

const POLISH = latin(
  ["Sprawozdanie roczne", "Zażółć gęślą jaźń"],
  [
    "Spotkanie zaczyna się o trzeciej.\nDziękuję za pomoc.",
    "Faktura została wysłana.\nProszę o potwierdzenie.",
  ],
  "Imię;Nazwisko;Miasto",
  [
    ["Łukasz", "Zofia", "Michał", "Agnieszka"],
    ["Wiśniewski", "Wójcik", "Kowalczyk", "Zieliński"],
    ["Kraków", "Łódź", "Gdańsk", "Poznań"],
  ],
  [
    "Jutrzejsze spotkanie zaczyna się o trzeciej. Omówimy sprzedaż w tym kwartale i plan na przyszły rok. Proszę przynieść opis produktów oraz aktualne ceny, żeby szybko podjąć decyzję.",
  ],
);

const CZECH = latin(
  ["Příliš žluťoučký kůň", "Výroční zpráva"],
  [
    "Schůzka začíná ve tři hodiny.\nDěkuji za pomoc.",
    "Faktura byla odeslána.\nProsím o potvrzení.",
  ],
  "Jméno;Příjmení;Město",
  [
    ["Jiří", "Tereza", "Petr", "Kateřina"],
    ["Dvořák", "Novotná", "Černý", "Svobodová"],
    ["Brno", "Plzeň", "Ostrava", "Praha"],
  ],
  [
    "Zítřejší schůzka začíná ve tři hodiny. Probereme prodej v tomto čtvrtletí a plán na příští rok. Přineste prosím popis výrobků a aktuální ceny, abychom mohli rychle rozhodnout.",
  ],
);

const RUSSIAN = latin(
  ["Отчёт о продажах", "Протокол собрания"],
  ["Встреча начнётся в три часа.\nСпасибо за помощь.", "Счёт отправлен.\nПрошу подтвердить."],
  "Имя;Отдел;Сумма",
  [
    ["Иван", "Мария", "Пётр", "Ольга"],
    ["Продажи", "Финансы", "Кадры"],
    ["1200", "3400", "560"],
  ],
  [
    "Завтрашняя встреча начнётся в три часа. Мы обсудим продажи в этом квартале и план на следующий год. Пожалуйста, принесите описание продуктов и актуальные цены, чтобы быстро принять решение.",
  ],
);

const GREEK = latin(
  ["Αναφορά πωλήσεων", "Πρακτικά συνεδρίασης"],
  [
    "Η συνάντηση αρχίζει στις τρεις.\nΕυχαριστώ για τη βοήθεια.",
    "Το τιμολόγιο στάλθηκε.\nΠαρακαλώ επιβεβαιώστε.",
  ],
  "Όνομα;Τμήμα;Ποσό",
  [
    ["Γιώργος", "Μαρία", "Νίκος", "Ελένη"],
    ["Πωλήσεις", "Λογιστήριο", "Προσωπικό"],
    ["1200", "3400", "560"],
  ],
  [
    "Η αυριανή συνάντηση αρχίζει στις τρεις. Θα συζητήσουμε τις πωλήσεις του τριμήνου και το σχέδιο για την επόμενη χρονιά. Παρακαλώ φέρτε την περιγραφή των προϊόντων και τις νέες τιμές.",
  ],
);

const TURKISH = latin(
  ["Yıllık satış raporu", "Şirket çalışanları"],
  [
    "Toplantı saat üçte başlıyor.\nYardımınız için teşekkürler.",
    "Fatura gönderildi.\nLütfen onaylayın.",
  ],
  "Ad;Şehir;Tutar",
  [
    ["Ayşe", "Mehmet", "Gülşen", "İbrahim"],
    ["İzmir", "Muğla", "Bursa", "Çorum"],
    ["1200", "3400", "560"],
  ],
  [
    "Yarınki toplantı saat üçte başlıyor. Bu çeyrekteki satışları ve gelecek yılın planını konuşacağız. Lütfen ürünlerin açıklamasını ve güncel fiyatları getirin, böylece hızlıca karar verebiliriz.",
  ],
);

const HEBREW = latin(
  ["דוח מכירות שנתי", "פרוטוקול ישיבה"],
  ["הפגישה מתחילה בשלוש.\nתודה על העזרה.", "החשבונית נשלחה.\nנא לאשר."],
  "שם;מחלקה;סכום",
  [
    ["דנה", "יוסי", "מיכל", "אבי"],
    ["מכירות", "כספים", "משאבי אנוש"],
    ["1200", "3400", "560"],
  ],
  [
    "הפגישה של מחר מתחילה בשלוש. נדבר על המכירות ברבעון הזה ועל התוכנית לשנה הבאה. נא להביא את תיאור המוצרים ואת המחירים המעודכנים כדי שנוכל להחליט מהר.",
  ],
);

const THAI = latin(
  ["รายงานการขายประจำปี", "บันทึกการประชุม"],
  ["การประชุมเริ่มเวลาบ่ายสามโมง\nขอบคุณสำหรับความช่วยเหลือ", "ส่งใบแจ้งหนี้แล้ว\nกรุณายืนยัน"],
  "ชื่อ;แผนก;จำนวนเงิน",
  [
    ["สมชาย", "สมหญิง", "วิชัย", "มาลี"],
    ["ฝ่ายขาย", "ฝ่ายบัญชี", "ฝ่ายบุคคล"],
    ["1200", "3400", "560"],
  ],
  [
    "การประชุมพรุ่งนี้เริ่มเวลาบ่ายสามโมง เราจะคุยเรื่องยอดขายในไตรมาสนี้และแผนสำหรับปีหน้า กรุณานำรายละเอียดสินค้าและราคาล่าสุดมาด้วย เพื่อให้ตัดสินใจได้เร็ว",
  ],
);

const ENGLISH = latin(
  ["Quarterly sales report", "Meeting notes"],
  [
    "Meeting at three.\nBring last week's data.",
    "The invoice was sent.\nPlease confirm by Friday.",
  ],
  "Name;Team;Amount",
  [
    ["Alice", "Bob", "Carol", "Dave"],
    ["Sales", "Finance", "People"],
    ["1200", "3400", "560"],
  ],
  [
    "Tomorrow's meeting starts at three. We will go over this quarter's sales and next year's plan. Please bring the product descriptions and the current prices so we can decide quickly.",
  ],
);

const CJK_ONLY: Language = {
  titles: ["会议纪要", "第三季度销售报告", "员工手册"],
  notes: ["会议纪要\n明天下午三点开会", "报销说明\n财务部周五处理"],
  header: "",
  row: () => [],
  paragraphs: [
    "本季度公司整体销售额同比增长百分之十二，其中华东地区贡献最大。新产品线在上市后的三个月内获得了良好的市场反馈。",
  ],
};

type Shape = "Title" | "Note" | "CSV 2" | "CSV 5" | "CSV 20" | "Paragraph";
const SHAPES: Shape[] = ["Title", "Note", "CSV 2", "CSV 5", "CSV 20", "Paragraph"];

function texts(language: Language, shape: Shape): string[] {
  const separator = language.separator ?? ",";
  const csv = (rows: number) =>
    language.header === ""
      ? []
      : [
          [
            language.header,
            ...Array.from({ length: rows }, (_, index) => language.row(index).join(separator)),
          ]
            .join("\n")
            .concat("\n"),
        ];
  if (shape === "Title") return language.titles.map((title) => `${title}\n`);
  if (shape === "Note") return language.notes.map((note) => `${note}\n`);
  if (shape === "Paragraph") return language.paragraphs.map((paragraph) => `${paragraph}\n`);
  return csv(Number(shape.slice(4)));
}

type Outcome =
  | "right and sure"
  | "right, flagged"
  | "wrong, flagged"
  | "as main"
  | "wrong and sure"
  | "refused";
const OUTCOMES: Outcome[] = [
  "right and sure",
  "right, flagged",
  "wrong, flagged",
  "as main",
  "wrong and sure",
  "refused",
];

function outcomeOf(bytes: Uint8Array, text: string): Outcome {
  const read = readText(bytes);
  if (read === null) return "refused";
  const right = read.text === text;
  if (read.unsure) return right ? "right, flagged" : "wrong, flagged";
  if (right) return "right and sure";
  return read.text === decodeDefaultOrder(bytes) ? "as main" : "wrong and sure";
}

const ROWS: [label: string, language: Language, write: (text: string) => Uint8Array][] = [
  ["UTF-8 (Chinese)", CHINESE, (text) => new TextEncoder().encode(text)],
  ["UTF-8 (French)", FRENCH, (text) => new TextEncoder().encode(text)],
  ["GBK", CHINESE, (text) => encode("gb18030", text)],
  ["GBK with kana", CHINESE_KANA, (text) => encode("gb18030", text)],
  ["GBK with rare name characters", CHINESE_NAMES, (text) => encode("gb18030", text)],
  ["Big5", TRADITIONAL, (text) => encode("big5", text)],
  ["Shift-JIS", JAPANESE, (text) => encode("shift_jis", text)],
  ["Shift-JIS, kanji only", KANJI_ONLY, (text) => encode("shift_jis", text)],
  ["EUC-JP", JAPANESE, (text) => encode("euc-jp", text)],
  ["EUC-JP, kanji only", KANJI_ONLY, (text) => encode("euc-jp", text)],
  ["EUC-KR", KOREAN, (text) => encode("euc-kr", text)],
  ["1252 French", FRENCH, (text) => encode("windows-1252", text)],
  ["1252 German", GERMAN, (text) => encode("windows-1252", text)],
  ["1252 Portuguese", PORTUGUESE, (text) => encode("windows-1252", text)],
  ["1252 Spanish", SPANISH, (text) => encode("windows-1252", text)],
  ["1252 Swedish", SWEDISH, (text) => encode("windows-1252", text)],
  ["1252 paired accents", PAIRED_ACCENTS, (text) => encode("windows-1252", text)],
  ["1250 Polish", POLISH, (text) => encode("windows-1250", text)],
  ["1250 Czech", CZECH, (text) => encode("windows-1250", text)],
  ["1251 Russian", RUSSIAN, (text) => encode("windows-1251", text)],
  ["KOI8-R Russian", RUSSIAN, (text) => encode("koi8-r", text)],
  ["1253 Greek", GREEK, (text) => encode("windows-1253", text)],
  ["1254 Turkish", TURKISH, (text) => encode("windows-1254", text)],
  ["1255 Hebrew", HEBREW, (text) => encode("windows-1255", text)],
  ["874 Thai", THAI, (text) => encode("windows-874", text)],
  ["UTF-16 LE, no mark (English)", ENGLISH, (text) => utf16(text, "le", false)],
  ["UTF-16 BE, no mark (English)", ENGLISH, (text) => utf16(text, "be", false)],
  ["UTF-16 LE, no mark (CJK only)", CJK_ONLY, (text) => utf16(text.trimEnd(), "le", false)],
  ["UTF-16 BE, no mark (CJK only)", CJK_ONLY, (text) => utf16(text.trimEnd(), "be", false)],
];

/** The table: per row and shape, how many files had each outcome. */
function measure(): Map<string, Map<Shape, Map<Outcome, number>>> {
  const table = new Map<string, Map<Shape, Map<Outcome, number>>>();
  for (const [label, language, write] of ROWS) {
    const byShape = new Map<Shape, Map<Outcome, number>>();
    for (const shape of SHAPES) {
      const counts = new Map<Outcome, number>();
      for (const raw of texts(language, shape)) {
        const text = label.includes("CJK only") ? raw.trimEnd() : raw;
        const outcome = outcomeOf(write(text), text);
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      }
      byShape.set(shape, counts);
    }
    table.set(label, byShape);
  }
  return table;
}

const SHORT: Record<Outcome, string> = {
  "right and sure": "sure",
  "right, flagged": "flagged",
  "wrong, flagged": "wrong, flagged",
  "as main": "as main",
  "wrong and sure": "WRONG AND SURE",
  refused: "REFUSED",
};

function printed(table: Map<string, Map<Shape, Map<Outcome, number>>>): string {
  const lines = [
    `| Encoding | ${SHAPES.join(" | ")} |`,
    `|---|${SHAPES.map(() => "---").join("|")}|`,
  ];
  for (const [label, byShape] of table) {
    const cells = SHAPES.map((shape) => {
      const counts = byShape.get(shape) ?? new Map();
      const parts = OUTCOMES.filter((outcome) => counts.has(outcome)).map(
        (outcome) => `${counts.get(outcome)} ${SHORT[outcome]}`,
      );
      return parts.join(", ") || "–";
    });
    lines.push(`| ${label} | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

describe("Text files in each encoding, by shape (#4032)", () => {
  test("none reads wrong and sure, and no text is refused", () => {
    const table = measure();
    console.log(printed(table));
    const bad: string[] = [];
    for (const [label, byShape] of table) {
      for (const [shape, counts] of byShape) {
        for (const outcome of ["wrong and sure", "refused"] as const) {
          if (counts.has(outcome))
            bad.push(`${label}, ${shape}: ${counts.get(outcome)} ${outcome}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  test("held-out corpora preserve previous-default text and sureness, with zero wrong-and-sure or refused files", () => {
    const before = readRightBefore(2000);
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    const strictGb = new TextDecoder("gb18030", { fatal: true });
    const strictUtf16Le = new TextDecoder("utf-16le", { fatal: true });
    const strictUtf16Be = new TextDecoder("utf-16be", { fatal: true });
    const mainUnsure = (bytes: Uint8Array): boolean => {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        try {
          strictUtf16Le.decode(bytes);
          return false;
        } catch {
          return true;
        }
      }
      if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        try {
          strictUtf16Be.decode(bytes);
          return false;
        } catch {
          return true;
        }
      }
      try {
        strictUtf8.decode(bytes);
        return false;
      } catch {
        // Not strict UTF-8; fall through to GB18030 as main did.
      }
      try {
        strictGb.decode(bytes);
        return false;
      } catch {
        return true;
      }
    };
    const corpora: {
      name: string;
      files: CorpusFile[];
      checkMainRight?: boolean;
      checkMainSureness?: boolean;
    }[] = [
      ...everydayUtf8Corpora(HELDOUT_SEED).map((c) => ({
        ...c,
        checkMainRight: true,
        checkMainSureness: true,
      })),
      ...everydayGbkCorpora(HELDOUT_SEED).map((c) => ({
        ...c,
        checkMainRight: true,
        checkMainSureness: true,
      })),
      ...everydayWin1252Corpora(HELDOUT_SEED).map((c) => ({
        ...c,
        checkMainRight: true,
        checkMainSureness: true,
      })),
      ...everydayEdgeCorpora(HELDOUT_SEED).map((c) => ({
        ...c,
        checkMainRight: true,
        checkMainSureness: true,
      })),
      {
        name: "readRightBefore (GBK)",
        files: before.gbk,
        checkMainRight: true,
        checkMainSureness: true,
      },
      {
        name: "readRightBefore (UTF-8)",
        files: before.utf8,
        checkMainRight: true,
        checkMainSureness: true,
      },
      {
        name: "Han between Latin (GBK)",
        files: hanBetweenLatin(1000),
        checkMainRight: true,
        checkMainSureness: true,
      },
      {
        name: "GBK with kana",
        files: gbkWithKana(1000),
        checkMainRight: true,
        checkMainSureness: true,
      },
      {
        name: "UTF-8 with one bad byte",
        files: utf8WithOneBadByte(400),
        checkMainRight: true,
        checkMainSureness: true,
      },
      ...probeEncodingsCorpora(HELDOUT_SEED),
      ...Object.keys(SINGLE_BYTE_WORDS).map((language) => ({
        name: `Single-byte words (${language})`,
        files: singleByteWords(language, 500),
      })),
      { name: "Kanji-only EUC-JP (3)", files: kanjiOnly(3, 200) },
      { name: "Kanji-only EUC-JP (4)", files: kanjiOnly(4, 200) },
      { name: "Kanji-only EUC-JP (8)", files: kanjiOnly(8, 200) },
      { name: "Kanji-only EUC-JP (15)", files: kanjiOnly(15, 200) },
      { name: "Two-char GBK valid UTF-8", files: twoCharacterGbkValidUtf8() },
      { name: "Control-delimited (^A)", files: controlDelimited() },
      { name: "One-byte files (0x80–0xFF)", files: oneByteFiles() },
    ];

    const lines = [
      "| Corpus | Files | Sure | Flagged | Wrong, flagged | As main | Wrong, sure | Refused | Main text diffs | Main sure diffs |",
      "|---|---|---|---|---|---|---|---|---|---|",
    ];
    const failures: string[] = [];

    for (const { name, files, checkMainRight, checkMainSureness } of corpora) {
      let sure = 0;
      let flagged = 0;
      let wrongFlagged = 0;
      let asMain = 0;
      let wrongSure = 0;
      let refused = 0;
      let mainTextDiffs = 0;
      let mainSureDiffs = 0;
      for (const file of files) {
        const expected = file.text.replace(/\r\n?/g, "\n");
        const mainText = decodeDefaultOrder(file.bytes);
        const mainRight = mainText === expected;
        const read = readText(file.bytes);
        if (checkMainRight && mainRight) {
          if (read === null || read.text !== mainText) {
            mainTextDiffs++;
          } else if (checkMainSureness && read.unsure !== mainUnsure(file.bytes)) {
            mainSureDiffs++;
          }
        }
        if (read === null) {
          refused++;
          continue;
        }
        const right = read.text === expected;
        if (read.unsure) {
          if (right) flagged++;
          else wrongFlagged++;
        } else if (right) {
          sure++;
        } else if (read.text === mainText) {
          asMain++;
        } else {
          wrongSure++;
        }
      }
      lines.push(
        `| ${name} | ${files.length} | ${sure} | ${flagged} | ${wrongFlagged} | ${asMain} | ${wrongSure} | ${refused} | ${checkMainRight ? mainTextDiffs : "–"} | ${checkMainRight ? mainSureDiffs : "–"} |`,
      );
      if (wrongSure > 0) failures.push(`${name}: ${wrongSure} wrong and sure`);
      if (refused > 0) failures.push(`${name}: ${refused} refused`);
      if (mainTextDiffs > 0) failures.push(`${name}: ${mainTextDiffs} main-right text diffs`);
      if (mainSureDiffs > 0) failures.push(`${name}: ${mainSureDiffs} main-right sureness diffs`);
    }
    console.log(lines.join("\n"));
    expect(failures).toEqual([]);

    // Every non-UTF-8 GBK interface string matches main's text and stays sure.
    let nonUtf8Diffs = 0;
    for (const text of Object.values(zhCN)) {
      if (!/\p{Script=Han}/u.test(text) || !encodable("gb18030", text)) continue;
      const bytes = encode("gb18030", text);
      try {
        strictUtf8.decode(bytes);
        continue;
      } catch {
        // Expected for normal GBK.
      }
      const read = readText(bytes);
      if (read?.text !== decodeDefaultOrder(bytes) || read?.unsure !== false) nonUtf8Diffs++;
    }
    expect(nonUtf8Diffs).toBe(0);
  });

  test("non-UTF-8 GBK interface strings stay 0% flagged at every Han length", () => {
    const han = (text: string) => [...text].filter((char) => /\p{Script=Han}/u.test(char)).length;
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    const strings = Object.values(zhCN).filter((text) => {
      if (!/\p{Script=Han}/u.test(text) || !encodable("gb18030", text)) return false;
      try {
        strictUtf8.decode(encode("gb18030", text));
        return false;
      } catch {
        return true;
      }
    });
    const byLength = new Map<number, { all: number; flagged: number }>();
    for (const text of strings) {
      const length = Math.min(han(text), 12);
      const entry = byLength.get(length) ?? { all: 0, flagged: 0 };
      entry.all++;
      if (readText(encode("gb18030", text))?.unsure) entry.flagged++;
      byLength.set(length, entry);
    }
    const rates = [...byLength]
      .sort(([a], [b]) => a - b)
      .map(
        ([length, { all, flagged }]) =>
          `${length === 12 ? "12+" : length}: ${((100 * flagged) / all).toFixed(1)}% of ${all}`,
      );
    console.log(rates.join("\n"));
    for (const [length, { flagged }] of byLength) {
      expect(flagged, `Han length ${length}`).toBe(0);
    }
  });

  test("Non-strict bars: mixed UTF-8+Latin-1 (600), one-accent 1252 CSV (600), and Ukrainian/Russian 1251 (200+ letters)", () => {
    const seeded = (seed: number) => {
      let state = seed >>> 0;
      return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0x100000000;
      };
    };
    const pickWith =
      (rng: () => number) =>
      <T>(items: readonly T[]): T =>
        items[Math.floor(rng() * items.length)] as T;

    // 1. UTF-8 with a Latin-1 line (600 non-strict files): 0 sure, report how many keep previous default text.
    const rngMixed = seeded(20261202);
    const pickMixed = pickWith(rngMixed);
    const utf8Lines = [
      "Budget: 1,200 € total.",
      "Temperature: 20.5 °C ± 0.2 °C.",
      "Notes — reviewed by team.",
      "第一季度港口费用统计。",
      "Résultats du trimestre — 45 €.",
    ];
    const latin1Lines = [
      "See you at the café.",
      "Prepared by René, Montréal.",
      "Café : crème brûlée, 12 €.",
      "Météo à Montréal: été chaud.",
    ];
    let mixedSure = 0;
    let mixedKeptMain = 0;
    let mixedOtherFlagged = 0;
    for (let i = 0; i < 600; i++) {
      const parts: Uint8Array[] = [];
      const uCount = 1 + Math.floor(rngMixed() * 3);
      const lCount = 1 + Math.floor(rngMixed() * 2);
      for (let j = 0; j < uCount; j++) {
        parts.push(new TextEncoder().encode(`${pickMixed(utf8Lines)}\n`));
      }
      for (let j = 0; j < lCount; j++) {
        parts.push(encode("windows-1252", `${pickMixed(latin1Lines)}\n`));
      }
      const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
      let offset = 0;
      for (const p of parts) {
        bytes.set(p, offset);
        offset += p.length;
      }
      const read = readText(bytes);
      expect(read).not.toBeNull();
      if (!read) continue;
      if (!read.unsure) mixedSure++;
      else if (read.text === decodeDefaultOrder(bytes)) mixedKeptMain++;
      else mixedOtherFlagged++;
    }
    expect(mixedSure).toBe(0);

    // 2. One-accent Windows-1252 CSV (600 files): 0 wrong-and-sure, report right / wrong flagged / as main.
    const rngCsv = seeded(20261203);
    const pickCsv = pickWith(rngCsv);
    const csvNames = [
      "René",
      "José",
      "Zoé",
      "André",
      "Chloé",
      "Noël",
      "Müller",
      "Jürgen",
      "Björn",
      "García",
      "François",
      "Schäfer",
      "Köln",
      "Zürich",
      "Düsseldorf",
    ];
    const csvItems = ["Berth", "Water", "Power", "Crane", "Fuel", "Storage"];
    let csvRight = 0;
    let csvWrongFlagged = 0;
    let csvAsMain = 0;
    let csvWrongSure = 0;
    for (let i = 0; i < 600; i++) {
      const text = `item,owner,amount\n${pickCsv(csvItems)},${pickCsv(csvNames)},${(10 + rngCsv() * 500).toFixed(2)}\n${pickCsv(csvItems)},Smith,${(10 + rngCsv() * 500).toFixed(2)}\n`;
      const bytes = encode("windows-1252", text);
      const read = readText(bytes);
      expect(read).not.toBeNull();
      if (!read) continue;
      if (read.text === text) csvRight++;
      else if (!read.unsure && read.text === decodeDefaultOrder(bytes)) csvAsMain++;
      else if (read.unsure) csvWrongFlagged++;
      else csvWrongSure++;
    }
    expect(csvWrongSure).toBe(0);
    expect(csvRight).toBeGreaterThan(150);

    // 3. Ukrainian & Russian Windows-1251 documents of 200+ letters (holding дії/події and Её).
    const rng1251 = seeded(20261204);
    const pick1251 = pickWith(rng1251);
    const ukClauses = [
      "Усі важливі події цього тижня зафіксовано у звіті відділу планування.",
      "Наступні дії команди узгоджено на нараді у понеділок вранці.",
      "Фінансовий звіт за перший квартал передано керівництву для перевірки.",
      "Документи щодо постачання обладнання зберігаються у спільному архіві.",
      "Оновлений графік роботи підрозділу набуває чинності з наступного місяця.",
      "Учасники проєкту підтвердили готовність основних матеріалів до обговорення.",
    ];
    const ruClauses = [
      "Её доклад о результатах первого квартала представлен руководству компании.",
      "Отчёт о продажах за третий квартал согласован финансовым отделом.",
      "Встреча назначена на понедельник утром в главном переговорном зале.",
      "Документы по поставкам оборудования обновлены и проверены специалистами.",
      "Её предложения по сокращению расходов включены в итоговый план работы.",
      "Все участники проекта подтвердили готовность материалов к обсуждению.",
    ];
    const measure1251 = (clauses: readonly string[]) => {
      let sure = 0;
      let flagged = 0;
      let wrong = 0;
      for (let i = 0; i < 200; i++) {
        let text = `${clauses[0]} ${clauses[1]}`;
        while (text.replace(/[^а-яА-ЯёЁіїєґІЇЄҐ]/g, "").length < 220) {
          text += ` ${pick1251(clauses)}`;
        }
        text += "\n";
        const read = readText(encode("windows-1251", text));
        if (read?.text === text && !read.unsure) sure++;
        else if (read?.text === text && read.unsure) flagged++;
        else wrong++;
      }
      return { sure, flagged, wrong };
    };
    const uk = measure1251(ukClauses);
    const ru = measure1251(ruClauses);
    expect(uk.wrong).toBe(0);
    expect(ru.wrong).toBe(0);
    expect(uk.sure).toBeGreaterThan(100);
    expect(ru.sure).toBe(200);

    console.log(
      [
        `UTF-8 + Latin-1 line (600): sure=${mixedSure}, keptMain=${mixedKeptMain}, otherFlagged=${mixedOtherFlagged}`,
        `One-accent 1252 CSV (600): right=${csvRight}, wrongFlagged=${csvWrongFlagged}, asMain=${csvAsMain}, wrongSure=${csvWrongSure}`,
        `Ukrainian 1251 >=200 letters (200): rightSure=${uk.sure}, rightFlagged=${uk.flagged}, wrong=${uk.wrong}`,
        `Russian 1251 >=200 letters (200): rightSure=${ru.sure}, rightFlagged=${ru.flagged}, wrong=${ru.wrong}`,
      ].join("\n"),
    );
  });
});
