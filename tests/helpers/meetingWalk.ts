/**
 * Calls written by a script, so a walk through a meeting can be made again word for word: a
 * 45-minute customer call with four people, in English, in Chinese with English product names, and
 * one that changes language halfway, with the three Documents its Folder holds. Every person and
 * company is invented.
 */

export type WalkLanguage = "en" | "zh-CN" | "mixed";

export interface WalkLine {
  /** 0 is the User, on the microphone; 1 to 3 are the others, on the computer's sound. */
  voice: 0 | 1 | 2 | 3;
  text: string;
  ms: number;
}

export interface WalkCall {
  title: string;
  lines: WalkLine[];
  documents: { name: string; text: string }[];
  /** What the User types while the call runs, each after so many lines. */
  typed: { after: number; text: string }[];
}

const DEPOTS = [
  ["Aldermoor", "奥德穆尔", 14, "March"],
  ["Birkfield", "伯克菲尔德", 9, "March"],
  ["Castlewick", "卡斯尔威克", 22, "April"],
  ["Dunmere", "邓米尔", 11, "April"],
  ["Eastbrook", "东溪", 17, "April"],
  ["Farrowdale", "法罗代尔", 8, "May"],
  ["Glenhythe", "格伦海斯", 13, "May"],
  ["Holmbury", "霍姆伯里", 19, "May"],
  ["Inverleat", "因弗利特", 7, "June"],
  ["Kingsmarsh", "金斯马什", 16, "June"],
  ["Langthorne", "兰索恩", 12, "June"],
  ["Millhaven", "米尔黑文", 21, "July"],
] as const;

const MONTHS_ZH: Record<string, string> = {
  March: "三月",
  April: "四月",
  May: "五月",
  June: "六月",
  July: "七月",
};

type Said = [voice: 0 | 1 | 2 | 3, text: string];

const OPENING: Record<"en" | "zh-CN", Said[]> = {
  en: [
    [0, "Thanks for joining, everyone. I'd like to settle the rollout of RouteDesk today."],
    [1, "Good morning. This is Priya Raman, I run operations at Halden Freight."],
    [2, "Tom Becker here, I look after the budget on our side."],
    [3, "And Marta Olsen. I'm responsible for the depots and the drivers."],
    [0, "We sent the offer on the second of December. Did you all have a chance to read it?"],
    [1, "We did. The scope is right. We want to start with twelve depots, not all thirty."],
    [2, "My question is the price. I have forty-two euros per vehicle per month in my notes."],
    [0, "Yes, forty-two euros per vehicle per month, that's what we can do for this contract."],
    [2, "Good. And the setup fee is six thousand euros, paid once."],
    [0, "Six thousand euros, paid once, that's correct."],
    [3, "The drivers worry about the tablets. Last time the training was far too short."],
    [0, "We'll do two training days per depot, and I'll send you the plan by Friday."],
  ],
  "zh-CN": [
    [0, "谢谢大家参加。今天我想把 RouteDesk 的上线计划定下来。"],
    [1, "早上好,我是林若溪,在海登货运负责运营。"],
    [2, "我是周承安,这边的预算由我来管。"],
    [3, "我是何思远,负责各个站点和司机。"],
    [0, "报价单是十二月二日发过去的,大家都看过了吗?"],
    [1, "看过了,范围没有问题。我们想先从十二个站点开始,不是全部三十个。"],
    [2, "我想问价格。我记的是每辆车每月四十二欧元。"],
    [0, "对,每辆车每月四十二欧元,这份合同我们可以按这个价格做。"],
    [2, "好的。另外安装费是六千欧元,只付一次。"],
    [0, "六千欧元,只付一次,没错。"],
    [3, "司机们担心平板电脑的使用,上次的培训时间太短了。"],
    [0, "每个站点我们安排两天培训,培训计划我周五之前发给你。"],
  ],
};

const depotLines = (
  [en, zh, vehicles, month]: (typeof DEPOTS)[number],
  at: number,
): Record<"en" | "zh-CN", Said[]> => {
  const gates = 2 + (at % 3);
  const minutes = 15 + at * 5;
  return {
    en: [
      [0, `Next is ${en}. How many vehicles are there?`],
      [3, `${en} has ${vehicles} vehicles and ${gates} gates. They load from five in the morning.`],
      [1, `The morning queue at ${en} is about ${minutes} minutes. That's what we want to bring down.`],
      [0, `RouteDesk can give each vehicle its gate before it arrives, so the queue at ${en} should shrink.`],
      [2, `What does ${en} cost us in the first year, with the hardware?`],
      [0, `I'll put ${en} in the cost sheet, with the tablets on their own line.`],
      [3, `The depot manager at ${en} wants the training outside the loading hours.`],
      [1, `Then ${en} goes live in ${month}. Is that fine for everybody?`],
      [3, `${month} works for ${en}, if the tablets come two weeks earlier.`],
      [0, `Agreed. ${en} in ${month}, tablets two weeks before.`],
    ],
    "zh-CN": [
      [0, `下一个是${zh}站。那边有多少辆车?`],
      [3, `${zh}站有 ${vehicles} 辆车,${gates} 个装卸口,早上五点开始装货。`],
      [1, `${zh}站早上排队大概 ${minutes} 分钟,我们就是想把这个时间降下来。`],
      [0, `RouteDesk 可以在车到之前就分好装卸口,${zh}站的排队时间应该会缩短。`],
      [2, `算上硬件,${zh}站第一年要花多少钱?`],
      [0, `我会把${zh}站写进费用表,平板电脑单独列一行。`],
      [3, `${zh}站的站长希望培训不要放在装货时间。`],
      [1, `那${zh}站${MONTHS_ZH[month]}上线,大家都可以吗?`],
      [3, `${MONTHS_ZH[month]}可以,只要平板电脑提前两周到。`],
      [0, `好,${zh}站${MONTHS_ZH[month]}上线,平板电脑提前两周到。`],
    ],
  };
};

const CLOSING: Record<"en" | "zh-CN", Said[]> = {
  en: [
    [2, "Let me sum up the money. Forty-two euros per vehicle, six thousand once, invoiced quarterly."],
    [1, "And we decide on the other eighteen depots in September, once Millhaven is live."],
    [3, "I'll send the list of depot managers to you by Wednesday."],
    [2, "I'll have the contract checked by our lawyer before the end of the month."],
    [0, "Then I'll send the training plan by Friday and the cost sheet by Tuesday."],
    [1, "One thing is still open. We don't know yet who pays for the lost tablets."],
    [0, "I'll take that back with me and give you an answer next week."],
    [1, "Thank you all. We speak again on the fourteenth of January."],
  ],
  "zh-CN": [
    [2, "我总结一下费用:每辆车四十二欧元,一次性六千欧元,按季度开票。"],
    [1, "其余十八个站点等米尔黑文站上线之后,九月再决定。"],
    [3, "站长名单我周三之前发给你。"],
    [2, "合同我月底之前请我们的律师看一遍。"],
    [0, "那我周五之前发培训计划,周二之前发费用表。"],
    [1, "还有一件事没有定:平板电脑丢了由谁来付钱。"],
    [0, "这个问题我带回去,下周给你们答复。"],
    [1, "谢谢大家,我们一月十四日再谈。"],
  ],
};

const DOCUMENTS: Record<"en" | "zh-CN", { name: string; text: string }[]> = {
  en: [
    {
      name: "Offer RouteDesk for Halden Freight.md",
      text: "# Offer: RouteDesk for Halden Freight\n\nOffer number BW-2026-118, 2 December 2026.\n\nBrightwater Systems offers RouteDesk for 30 depots of Halden Freight.\n\nThe setup fee is 6,000 euros, paid once.\n\nTraining: two days per depot.\n",
    },
    {
      name: "Price list 2026.md",
      text: "# Price list 2026\n\nRouteDesk costs 48 euros per vehicle per month.\n\nA contract of more than 100 vehicles gets a discount of 5 percent.\n\nTablets cost 310 euros each.\n",
    },
    {
      name: "Notes from November.md",
      text: "# Halden Freight, 18 November 2026\n\nPriya Raman wants shorter morning queues at the depots.\n\nMarta Olsen asked for longer driver training.\n\nTom Becker will decide on the budget in December.\n",
    },
  ],
  "zh-CN": [
    {
      name: "海登货运 RouteDesk 报价单.md",
      text: "# 报价单:海登货运 RouteDesk\n\n报价编号 BW-2026-118,2026 年 12 月 2 日。\n\n清源系统为海登货运的 30 个站点提供 RouteDesk。\n\n安装费为 6,000 欧元,只付一次。\n\n培训:每个站点两天。\n",
    },
    {
      name: "2026 年价目表.md",
      text: "# 2026 年价目表\n\nRouteDesk 每辆车每月 48 欧元。\n\n超过 100 辆车的合同享受 5% 的折扣。\n\n平板电脑每台 310 欧元。\n",
    },
    {
      name: "十一月会议记录.md",
      text: "# 海登货运,2026 年 11 月 18 日\n\n林若溪希望缩短各站点早上的排队时间。\n\n何思远要求延长司机培训。\n\n周承安十二月决定预算。\n",
    },
  ],
};

const TYPED: Record<"en" | "zh-CN", { after: number; text: string }[]> = {
  en: [
    { after: 6, text: "12 depots first, not 30" },
    { after: 12, text: "Marta: training was too short last time!" },
    { after: 90, text: "ask Jonas about lost tablets" },
  ],
  "zh-CN": [
    { after: 6, text: "先 12 个站点,不是 30 个" },
    { after: 12, text: "何思远:上次培训太短!" },
    { after: 90, text: "平板丢失的事问一下小顾" },
  ],
};

const TITLES: Record<WalkLanguage, string> = {
  en: "Halden Freight rollout",
  "zh-CN": "海登货运上线计划",
  mixed: "Halden Freight 上线计划",
};

/** `minutes` of call: the opening, depot after depot until the time is used, and the closing. */
export function walkCall(language: WalkLanguage, minutes = 45): WalkCall {
  const first = language === "zh-CN" ? "zh-CN" : "en";
  const last = language === "en" ? "en" : "zh-CN";
  const depots = DEPOTS.map(depotLines);
  const middle = depots.flatMap((each, at) => each[at < depots.length / 2 ? first : last]);
  const said = [...OPENING[first], ...middle, ...CLOSING[last]];
  // Every line lasts as long as its share of the call, so its times are the same each run.
  const ms = Math.max(4_000, Math.floor((minutes * 60_000) / said.length / 1_000) * 1_000);
  return {
    title: TITLES[language],
    lines: said.map(([voice, text]) => ({ voice, text, ms })),
    documents: DOCUMENTS[first],
    typed: TYPED[first],
  };
}
