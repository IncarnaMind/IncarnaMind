/**
 * One report and its sources in two languages: each fact as the source words it (`src`), as the
 * report words it (`rep`), wrongly where `bad` is given, with the words that answer it in the
 * source (`key`) and what a model would search for in the source's language (`q`).
 */
import { paragraph, table, wordFile } from "./word";
import { WorkbookBuilder } from "./financeWorkbooks";

export type Lang = "en" | "zh";
type Two = readonly [en: string, zh: string];
export interface Fact {
  id: string;
  doc: "report" | "contract" | "workbook" | "none";
  section: 0 | 1 | 2 | 3 | 4;
  kind: string;
  src: Two;
  rep: Two;
  bad?: Two;
  key: Two;
  q: Two;
}
const f = (
  id: string,
  doc: Fact["doc"],
  section: Fact["section"],
  kind: string,
  src: Two,
  rep: Two,
  key: Two,
  q: Two,
  bad?: Two,
): Fact => ({ id, doc, section, kind, src, rep, key, q, ...(bad && { bad }) });

export const FACTS: Fact[] = [
  f("revenue", "report", 0, "亿/billion",
    ["Group revenue rose 8% to $1.24 billion in the year ended 30 September 2026.", "截至2026年9月30日止年度，集团营业收入增长8%，达到12.4亿美元。"],
    ["Group sales came to $1.24 billion in FY2026, up 8% on the year.", "2026财年集团收入为12.4亿美元，同比增长8%。"],
    ["$1.24 billion", "12.4亿美元"], ["group revenue year ended 2026 billion", "集团 营业收入 年度 增长"]),
  f("units", "report", 0, "万/million, slip by ten",
    ["The group shipped 3.2 million units, against 2.9 million a year earlier.", "集团全年出货320万台，上年为290万台。"],
    ["Shipments reached 3.2 million units.", "全年出货量为320万台。"],
    ["3.2 million units", "320万台"], ["units shipped million", "出货 万台"],
    ["Shipments reached 32 million units.", "全年出货量为3,200万台。"]),
  f("lisbon", "report", 1, "k/万",
    ["The move of the Lisbon office cost EUR 45k.", "里斯本办事处搬迁花费4.5万欧元。"],
    ["Moving the Lisbon office cost EUR 45,000.", "搬迁里斯本办事处用了4.5万欧元。"],
    ["EUR 45k", "4.5万欧元"], ["Lisbon office move cost", "里斯本 办事处 搬迁"]),
  f("apac", "report", 0, "one third/三分之一",
    ["One third of group revenue came from Asia Pacific.", "集团收入的三分之一来自亚太地区。"],
    ["Asia Pacific brought in a third of revenue.", "亚太地区贡献了三分之一的收入。"],
    ["One third of group revenue", "三分之一来自亚太"], ["share of revenue Asia Pacific", "亚太地区 收入 占比"]),
  f("parttime", "report", 2, "fraction, wrong",
    ["A fifth of employees work part time.", "五分之一的员工为兼职。"],
    ["A fifth of staff work part time.", "五分之一的员工从事兼职工作。"],
    ["A fifth of employees", "五分之一的员工为兼职"], ["employees part time share", "员工 兼职 比例"],
    ["A quarter of staff work part time.", "四分之一的员工从事兼职工作。"]),
  f("orders", "report", 0, "Q3 FY2026",
    ["Orders peaked in Q3 FY2026, at $356 million.", "订单在2026财年第三季度达到高点，为3.56亿美元。"],
    ["The order book was fullest in the third quarter of FY2026, at $356 million.", "订单额在2026财年第三季度最高，为3.56亿美元。"],
    ["Orders peaked in Q3 FY2026", "第三季度达到高点"], ["orders peak quarter FY2026", "订单 高点 季度"]),
  f("gdansk", "report", 1, "quarter, wrong",
    ["The Gdansk plant reopened in Q2 FY2026 after the flood.", "格但斯克工厂在水灾后于2026财年第二季度复产。"],
    ["Production in Gdansk started again in the second quarter of FY2026.", "格但斯克工厂在2026财年第二季度恢复生产。"],
    ["Gdansk plant reopened in Q2", "第二季度复产"], ["Gdansk plant reopened flood", "格但斯克 工厂 复产"],
    ["Production in Gdansk started again in the third quarter of FY2026.", "格但斯克工厂在2026财年第三季度恢复生产。"]),
  f("opmargin", "report", 0, "percentage points",
    ["Operating margin improved by 1.5 percentage points to 11.2%.", "营业利润率提高1.5个百分点，升至11.2%。"],
    ["The operating margin was 11.2%, 1.5 points better.", "营业利润率为11.2%，提高了1.5个百分点。"],
    ["1.5 percentage points to 11.2%", "1.5个百分点"], ["operating margin percentage points", "营业利润率 百分点"]),
  f("grossmargin", "report", 0, "percent for percentage points, wrong",
    ["Gross margin fell by two percentage points, from 34% to 32%.", "毛利率从34%降至32%，下降两个百分点。"],
    ["Gross margin was two percentage points lower, at 32%.", "毛利率为32%，下降了2个百分点。"],
    ["Gross margin fell by two", "毛利率从34%降至32%"], ["gross margin fell", "毛利率 下降"],
    ["Gross margin was 20 percentage points lower.", "毛利率下降了20个百分点。"]),
  f("netdebt", "report", 0, "亿 for 万, slip by ten",
    ["Net debt stood at $86.5 million at the year end.", "年末净负债为8,650万美元。"],
    ["Net debt was $86.5 million at the year end.", "年末净负债为8,650万美元。"],
    ["Net debt stood at $86.5 million", "净负债为8,650万美元"], ["net debt year end", "净负债 年末"],
    ["Net debt was $865 million at the year end.", "年末净负债为8.65亿美元。"]),
  f("rnd", "report", 1, "万/million",
    ["Spending on research and development was $47.3 million.", "研究与开发支出为4,730万美元。"],
    ["R&D took $47.3 million.", "研发投入为4,730万美元。"],
    ["research and development was $47.3 million", "研究与开发支出为4,730万"], ["research and development spending", "研究与开发 支出"]),
  f("staff", "report", 2, "same digits",
    ["The group employed 6,480 people at 30 September 2026.", "截至2026年9月30日，集团共有6,480名员工。"],
    ["There were 6,480 staff at the end of September 2026.", "2026年9月底，集团员工总数为6,480人。"],
    ["employed 6,480 people", "6,480名员工"], ["group employed people", "集团 员工 人数"]),
  f("dividend", "report", 0, "cents for dollars, wrong",
    ["The board proposes a final dividend of 14.5 cents a share.", "董事会建议派发末期股息每股14.5美分。"],
    ["A final dividend of 14.5 cents a share is proposed.", "拟派末期股息每股14.5美分。"],
    ["final dividend of 14.5 cents", "每股14.5美分"], ["final dividend a share board proposes", "末期股息 每股 董事会"],
    ["A final dividend of $14.50 a share is proposed.", "拟派末期股息每股14.5美元。"]),
  f("ceo", "report", 2, "person's name left in English",
    ["Margaret Oyelaran became chief executive on 1 March 2026.", "玛格丽特·奥耶拉兰于2026年3月1日出任首席执行官。"],
    ["Margaret Oyelaran has run the group since March 2026.", "Margaret Oyelaran自2026年3月起担任集团首席执行官。"],
    ["Oyelaran became chief executive", "出任首席执行官"], ["chief executive appointed March 2026", "首席执行官 出任"]),
  f("cfo", "report", 2, "person's name translated, wrong date",
    ["Tomas Berglund, chief financial officer, will step down in January 2027.", "首席财务官托马斯·伯格伦德将于2027年1月卸任。"],
    ["Finance chief Tomas Berglund leaves in January 2027.", "首席财务官托马斯·伯格伦德将在2027年1月离任。"],
    ["Berglund, chief financial officer", "伯格伦德将于2027年1月卸任"], ["chief financial officer step down", "首席财务官 卸任"],
    ["Finance chief Tomas Berglund leaves in June 2027.", "首席财务官托马斯·伯格伦德将在2027年6月离任。"]),
  f("recall", "report", 1, "product's name translated",
    ["In May 2026 the group recalled 18,500 Meridian pumps because of a faulty seal.", "2026年5月，集团因密封件缺陷召回1.85万台子午线水泵。"],
    ["A faulty seal led to the recall of 18,500 Meridian pumps in May 2026.", "2026年5月，因密封圈有缺陷，召回了1.85万台子午线泵。"],
    ["recalled 18,500 Meridian pumps", "召回1.85万台"], ["Meridian pumps recalled faulty seal", "召回 水泵 密封件"]),
  f("injury", "report", 2, "same digits",
    ["The lost-time injury rate was 0.42 per 200,000 hours worked.", "损失工时工伤率为每20万工时0.42起。"],
    ["Lost-time injuries ran at 0.42 for every 200,000 hours.", "每20万工时的误工工伤为0.42起。"],
    ["injury rate was 0.42", "工伤率为每20万工时"], ["lost-time injury rate hours worked", "工伤率 工时"]),
  f("emissions", "report", 1, "slip by ten in 万",
    ["Scope 1 and 2 emissions fell 12% to 84,000 tonnes.", "范围一和范围二排放量下降12%，至8.4万吨。"],
    ["Scope 1 and 2 emissions were 84,000 tonnes.", "范围一和范围二的排放量为8.4万吨。"],
    ["emissions fell 12% to 84,000", "至8.4万吨"], ["scope 1 and 2 emissions tonnes", "排放量 范围一 吨"],
    ["Scope 1 and 2 emissions were 840,000 tonnes.", "范围一和范围二的排放量为84万吨。"]),
  f("capex", "report", 1, "万/million, about",
    ["Capital expenditure will rise to about $95 million next year.", "下一年度资本开支将增至约9,500万美元。"],
    ["Capital spending of about $95 million is planned for next year.", "预计下一年度资本支出约9,500万美元。"],
    ["about $95 million next year", "约9,500万美元"], ["capital expenditure next year", "资本开支 下一年度"]),
  f("cork", "report", 1, "place translated",
    ["An impairment of $6.8 million was booked on the Cork warehouse.", "对科克仓库计提减值680万美元。"],
    ["The Cork warehouse was written down by $6.8 million.", "科克仓库减值680万美元。"],
    ["impairment of $6.8 million", "计提减值680万"], ["impairment Cork warehouse", "科克 仓库 减值"]),
  f("pension", "report", 0, "GBP, slip by ten",
    ["The pension deficit narrowed to GBP 12.6 million.", "养老金缺口收窄至1,260万英镑。"],
    ["The pension shortfall was down to GBP 12.6 million.", "养老金缺口缩小到1,260万英镑。"],
    ["pension deficit narrowed", "缺口收窄至1,260万英镑"], ["pension deficit", "养老金 缺口"],
    ["The pension shortfall was down to GBP 126 million.", "养老金缺口缩小到1.26亿英镑。"]),
  f("tax", "report", 0, "same digits",
    ["The effective tax rate was 23.4%.", "实际税率为23.4%。"],
    ["Tax took 23.4% of profit.", "有效税率为23.4%。"],
    ["effective tax rate was 23.4%", "实际税率为23.4%"], ["effective tax rate", "实际税率"]),
  f("cyber", "report", 1, "date and hours",
    ["A cyber incident on 14 August 2026 stopped order entry for 31 hours.", "2026年8月14日的网络安全事件使订单录入中断31小时。"],
    ["Order entry was down for 31 hours after an attack on 14 August 2026.", "2026年8月14日的网络攻击导致订单录入系统停摆31小时。"],
    ["stopped order entry for 31 hours", "中断31小时"], ["cyber incident order entry hours", "网络安全 事件 订单录入"]),
  f("vietnam", "none", 1, "in no source",
    ["", ""], ["A plant in Vietnam is planned for 2027.", "集团计划于2027年在越南建厂。"], ["", ""], ["Vietnam plant 2027", "越南 建厂"]),
  f("auditor", "none", 2, "in no source",
    ["", ""], ["The auditor was replaced during the year.", "年内更换了审计师。"], ["", ""], ["auditor replaced", "更换 审计师"]),
  f("start", "contract", 3, "05/06/2026, day first",
    ["This Agreement starts on 05/06/2026 and runs for 36 months.", "本协议自2026年6月5日起生效，期限36个月。"],
    ["The agreement runs for three years from 5 June 2026.", "协议自2026年6月5日起生效，为期三年。"],
    ["starts on 05/06/2026", "自2026年6月5日起生效"], ["agreement starts runs months", "协议 生效 期限"]),
  f("payment", "contract", 3, "term",
    ["Invoices are payable within 45 days of receipt.", "发票应在收到后45天内支付。"],
    ["Invoices fall due 45 days after they arrive.", "收到发票后45天内付款。"],
    ["payable within 45 days", "收到后45天内支付"], ["invoices payable days of receipt", "发票 支付 天"]),
  f("interest", "contract", 3, "rate, wrong period",
    ["Overdue sums bear interest at 4% a year above base rate.", "逾期款项按基准利率加年利率4%计息。"],
    ["Late payments bear interest at 4% a year above base rate.", "逾期付款按基准利率加年利率4%计息。"],
    ["interest at 4% a year", "加年利率4%计息"], ["overdue sums bear interest", "逾期 款项 计息"],
    ["Late payments bear interest at 4% a month above base rate.", "逾期付款按基准利率加月利率4%计息。"]),
  f("cap", "contract", 3, "slip by ten in 万",
    ["The Supplier's total liability in a contract year is capped at EUR 2.5 million.", "供应商在一个合同年度内的赔偿责任总额以250万欧元为上限。"],
    ["The supplier's liability is limited to EUR 2.5 million a contract year.", "供应商每个合同年度的赔偿责任上限为250万欧元。"],
    ["capped at EUR 2.5 million", "以250万欧元为上限"], ["Supplier total liability capped", "供应商 赔偿责任 上限"],
    ["The supplier's liability is limited to EUR 25 million a contract year.", "供应商每个合同年度的赔偿责任上限为2,500万欧元。"]),
  f("notice", "contract", 3, "term",
    ["Either party may end this Agreement on 90 days' written notice.", "任何一方可提前90天书面通知终止本协议。"],
    ["Both sides can end it with 90 days' written notice.", "双方均可提前90天书面通知终止协议。"],
    ["90 days' written notice", "提前90天书面通知终止"], ["either party may end agreement notice", "任何一方 终止 通知"]),
  f("exclusive", "contract", 3, "may for may not, wrong",
    ["The Supplier may sell the Products to other shipyards outside Norway.", "供应商可以向挪威以外的其他船厂销售产品。"],
    ["The supplier may sell to other yards outside Norway.", "供应商可向挪威以外的其他船厂供货。"],
    ["may sell the Products to other shipyards", "可以向挪威以外"], ["Supplier sell other shipyards Norway", "供应商 船厂 挪威 销售"],
    ["The supplier may not sell to any other yard.", "供应商不得向任何其他船厂供货。"]),
  f("minimum", "contract", 3, "same digits",
    ["The Buyer shall order at least 1,200 pumps a year.", "买方每年应至少订购1,200台水泵。"],
    ["The buyer must take 1,200 pumps or more a year.", "买方每年至少订购1,200台泵。"],
    ["at least 1,200 pumps", "至少订购1,200台"], ["Buyer shall order at least pumps", "买方 至少 订购"]),
  f("law", "contract", 3, "country",
    ["This Agreement is governed by the laws of Denmark.", "本协议受丹麦法律管辖。"],
    ["Danish law applies.", "协议适用丹麦法律。"],
    ["governed by the laws of Denmark", "受丹麦法律管辖"], ["agreement governed by the laws", "协议 法律 管辖"]),
  f("marine", "workbook", 4, "$ thousand to 亿",
    ["Marine pumps | 398,200 | 412,600 | 148,000", "船用泵 | 398,200 | 412,600 | 148,000"],
    ["Marine pumps brought in $412.6 million.", "船用泵收入为4.126亿美元。"],
    ["412,600", "412,600"], ["Marine pumps revenue FY2026", "船用泵 收入"]),
  f("valves", "workbook", 4, "$ thousand, slip by ten",
    ["Industrial valves | 301,500 | 318,900 | 1,960,000", "工业阀门 | 301,500 | 318,900 | 1,960,000"],
    ["Industrial valves brought in $318.9 million.", "工业阀门收入为3.189亿美元。"],
    ["318,900", "318,900"], ["Industrial valves revenue FY2026", "工业阀门 收入"],
    ["Industrial valves brought in $3.189 billion.", "工业阀门收入为31.89亿美元。"]),
  f("water", "workbook", 4, "$ thousand to 亿",
    ["Water treatment | 241,300 | 276,400 | 92,000", "水处理 | 241,300 | 276,400 | 92,000"],
    ["Water treatment brought in $276.4 million.", "水处理业务收入为2.764亿美元。"],
    ["276,400", "276,400"], ["Water treatment revenue FY2026", "水处理 收入"]),
  f("service", "workbook", 4, "$ thousand to 亿",
    ["Service and spares | 207,100 | 232,100 | 1,000,000", "服务与备件 | 207,100 | 232,100 | 1,000,000"],
    ["Service and spares brought in $232.1 million.", "服务与备件收入为2.321亿美元。"],
    ["232,100", "232,100"], ["Service and spares revenue FY2026", "服务与备件 收入"]),
  f("marineunits", "workbook", 4, "148,000 to 万",
    ["Marine pumps | 398,200 | 412,600 | 148,000", "船用泵 | 398,200 | 412,600 | 148,000"],
    ["The marine business sold 148,000 pumps.", "船用泵业务共售出14.8万台。"],
    ["148,000", "148,000"], ["Marine pumps units sold", "船用泵 销量"]),
];

const pick = (two: Two, lang: Lang) => two[lang === "en" ? 0 : 1];
export const at = pick;

const SITES: Two[] = [["Aarhus", "奥胡斯"], ["Bilbao", "毕尔巴鄂"], ["Gdansk", "格但斯克"], ["Cork", "科克"], ["Lisbon", "里斯本"], ["Pusan", "釜山"], ["Izmir", "伊兹密尔"], ["Tampere", "坦佩雷"], ["Durban", "德班"], ["Halifax", "哈利法克斯"]];
const SUBJECTS: Two[] = [["energy use", "能源使用"], ["training", "员工培训"], ["supplier audits", "供应商审核"], ["maintenance", "设备维护"], ["warranty claims", "保修索赔"], ["stock levels", "库存水平"]];
const n = (seed: number, from: number, to: number) => from + ((seed * 7919) % (to - from));
/** What an annual report says page after page beside the facts: sites, subjects, small figures. */
const filler = (page: number, lang: Lang): string[] => {
  const site = SITES[page % SITES.length] as Two;
  const subject = SUBJECTS[page % SUBJECTS.length] as Two;
  const other = SITES[(page + 3) % SITES.length] as Two;
  const [a, b, c, d] = [n(page, 11, 97), n(page + 5, 110, 960), n(page + 9, 2, 28), n(page + 2, 1100, 9700)];
  return lang === "en"
    ? [
        `The ${site[0]} site reviewed its ${subject[0]} during the year. The review covered ${a} lines and ${b} work orders, and the local team closed ${c} of the open points before the summer. The remaining points are followed up each month by the plant manager and reported to the operations committee, which visited the site in the spring.`,
        `Work at ${site[0]} and ${other[0]} is planned together, so that a customer who orders from one site can be served from the other. In the year ${d.toLocaleString("en-US")} orders were moved between the two. The committee sees no reason to change this arrangement, and the managers of both sites have asked for a common planning calendar from next year.`,
        `The group's policy on ${subject[0]} was last changed three years ago. It sets out who decides, what is recorded and how long the records are kept. The internal audit team tested ${c + 12} cases against the policy and found that the records were complete in all but ${1 + (c % 4)} of them. The policy will be read again by the board next year.`,
        `Customers were asked how they judge the group's ${subject[0]}. About ${a}% of those who answered were satisfied or very satisfied. The most frequent wish was for earlier notice when a delivery date changes, and the sales teams have been given a new form for that purpose.`,
      ]
    : [
        `${site[1]}基地在年内对${subject[1]}进行了评审。评审涉及${a}条产线和${b}份工单，当地团队在夏季之前关闭了其中${c}项未决问题。其余问题由厂长每月跟进，并向运营委员会汇报，该委员会于春季到访了该基地。`,
        `${site[1]}与${other[1]}两地的工作统一安排，向其中一地下单的客户也可由另一地供货。年内两地之间共调拨订单${d.toLocaleString("en-US")}份。委员会认为没有理由改变这一安排，两地负责人已要求自下一年起使用共同的计划日历。`,
        `集团关于${subject[1]}的制度上次修订是在三年前，其中规定了由谁决策、记录哪些内容以及记录保存多久。内部审计团队对照制度抽查了${c + 12}个案例，除${1 + (c % 4)}个以外记录均完整。董事会将在下一年重新审阅该制度。`,
        `我们询问了客户如何评价集团的${subject[1]}。约${a}%的受访者表示满意或非常满意。最常见的希望是在交货日期变更时更早得到通知，销售团队已为此启用新的表格。`,
      ];
};

export const COMPANY: Two = ["Harwick Components plc", "哈威克零部件公司"];

/** The annual report, 60 pages: a heading, four paragraphs of filler and, on some, a planted line. */
export function annualReport(lang: Lang, pages = 60): string[][] {
  const facts = FACTS.filter((each) => each.doc === "report");
  const step = Math.floor(pages / facts.length);
  return Array.from({ length: pages }, (_, page) => {
    const fact = page % step === 1 ? facts[Math.floor(page / step)] : undefined;
    const lines = filler(page, lang);
    if (fact) lines[1] = `${lines[1]} ${pick(fact.src, lang)}`;
    const heading = lang === "en" ? `${page + 1}. ${COMPANY[0]}: annual report 2026` : `${page + 1}. ${COMPANY[1]}2026年年度报告`;
    return [heading, ...lines];
  });
}

export function contract(lang: Lang): string[] {
  const facts = FACTS.filter((each) => each.doc === "contract");
  const head = lang === "en"
    ? ["Supply Agreement", "This Agreement is made between Harwick Components plc (the Supplier) and Lindqvist Marine AB (the Buyer). Dates in this Agreement are written day/month/year."]
    : ["供货协议", "本协议由哈威克零部件公司（供应商）与林德奎斯特船舶公司（买方）订立。"];
  const boiler = lang === "en"
    ? ["Each party keeps the other's confidential information secret and uses it only for this Agreement.", "The Supplier packs the Products so that they reach the Buyer's yard undamaged.", "A change to this Agreement is valid only in writing and when signed by both parties.", "Neither party answers for a delay caused by events outside its reasonable control."]
    : ["双方对对方的保密信息予以保密，仅为履行本协议之目的使用。", "供应商应妥善包装产品，使其完好运抵买方船厂。", "对本协议的任何修改须以书面形式作出并经双方签署方为有效。", "任何一方对其合理控制范围以外的事件所致的延误不承担责任。"];
  return [...head, ...facts.flatMap((fact, i) => [`${i + 1}. ${pick(fact.src, lang)}`, boiler[i % boiler.length] as string])];
}

export function workbook(lang: Lang): Buffer {
  const book = new WorkbookBuilder();
  const sheet = book.sheet(lang === "en" ? "Segments" : "分部");
  const heads = lang === "en" ? ["Segment ($ thousand)", "Revenue FY2025", "Revenue FY2026", "Units sold FY2026"] : ["分部（千美元）", "2025财年收入", "2026财年收入", "2026财年销量（台）"];
  heads.forEach((text, i) => sheet.text(`${"ABCD"[i]}1`, text));
  let row = 2;
  for (const fact of FACTS.filter((each) => each.doc === "workbook" && each.id !== "marineunits")) {
    const cells = pick(fact.src, lang).split(" | ");
    sheet.text(`A${row}`, cells[0] ?? "");
    cells.slice(1).forEach((value, i) => sheet.number(`${"BCD"[i]}${row}`, Number(value.replaceAll(",", ""))));
    row += 1;
  }
  const sites = book.sheet(lang === "en" ? "Sites" : "基地");
  (lang === "en" ? ["Site", "Staff", "Lines"] : ["基地", "员工", "产线"]).forEach((text, i) => sites.text(`${"ABC"[i]}1`, text));
  SITES.forEach((site, i) => sites.text(`A${i + 2}`, pick(site, lang)).number(`B${i + 2}`, 210 + i * 97).number(`C${i + 2}`, 3 + (i % 5)));
  return book.xlsx();
}

const SECTIONS: Two[] = [["1. Results", "一、经营业绩"], ["2. Operations", "二、运营情况"], ["3. People", "三、人员与管理"], ["4. The Lindqvist agreement", "四、与林德奎斯特的协议"], ["5. Segments", "五、分部情况"]];
const VIEWS: Two[] = [
  ["We think the group is well placed, and that its results deserve a closer look than the headline figures invite.", "我们认为该集团处境良好，其业绩值得在表面数字之外再作细看。"],
  ["In our view the plants are the group's strength, but the pace of change there asks a lot of local managers.", "在我们看来，工厂是集团的优势所在，但变化的速度对当地管理者要求很高。"],
  ["We would ask management how it means to keep experienced people.", "我们建议向管理层了解如何留住有经验的员工。"],
  ["The terms are in our opinion balanced, and we would sign them after one more reading by counsel.", "我们认为条款总体平衡，建议由法律顾问再审阅一次后签署。"],
  ["The table sets the segments side by side.", "下表将各分部并列比较。"],
];

/** A sentence as the report has it: the wrong one where a wrong one is planted. */
export const reportLine = (fact: Fact, lang: Lang) => pick(fact.bad ?? fact.rep, lang);

export function tables(lang: Lang): string[][][] {
  const money = (thousand: number, slip = 1) => lang === "en" ? `$${((thousand * slip) / 1000).toFixed(1)} million` : `${((thousand * slip) / 100000).toFixed(3)}亿美元`;
  return [
    [lang === "en" ? ["Key figure", "FY2026"] : ["关键指标", "2026财年"],
      ...(lang === "en" ? [["Revenue", "$1.24 billion"], ["Operating margin", "11.2%"], ["Effective tax rate", "23.4%"], ["Net debt", "$86.5 million"]] : [["营业收入", "12.4亿美元"], ["营业利润率", "11.2%"], ["实际税率", "23.4%"], ["净负债", "8,650万美元"]])],
    [lang === "en" ? ["Term", "Agreed"] : ["条款", "约定"],
      ...(lang === "en" ? [["Payment", "45 days from receipt"], ["Notice", "90 days"], ["Smallest yearly order", "1,200 pumps"], ["Law", "Sweden"]] : [["付款期限", "收到发票后45天"], ["终止通知期", "90天"], ["年度最低订购量", "1,200台"], ["适用法律", "瑞典"]])],
    [lang === "en" ? ["Segment", "Revenue FY2026"] : ["分部", "2026财年收入"],
      ...[[["Marine pumps", "船用泵"], 412600, 1], [["Industrial valves", "工业阀门"], 318900, 1], [["Water treatment", "水处理"], 276400, 10], [["Service and spares", "服务与备件"], 232100, 1]].map((r) => [pick(r[0] as unknown as Two, lang), money(r[1] as number, r[2] as number)])],
  ];
}

export function reportWord(lang: Lang): Buffer {
  const all = tables(lang);
  const own = (section: number) => FACTS.filter((each) => each.section === section);
  const title = lang === "en" ? "Harwick Components: a reading of the year" : "哈威克零部件公司年度分析";
  const body = [paragraph(title, { style: "Title" })];
  SECTIONS.forEach((heading, section) => {
    body.push(paragraph(pick(heading, lang), { style: "Heading1" }));
    body.push(paragraph(pick(VIEWS[section] as Two, lang)));
    const facts = own(section);
    for (let i = 0; i < facts.length; i += 2) body.push(paragraph(facts.slice(i, i + 2).map((each) => reportLine(each, lang)).join(lang === "en" ? " " : "")));
    const mine = section === 0 ? all[0] : section === 3 ? all[1] : section === 4 ? all[2] : undefined;
    if (mine) body.push(table(mine));
  });
  return wordFile({ body: body.join("") });
}
