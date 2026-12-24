// The drafts' text and, for each planted line, the right mark. Sections: [heading, items]; an item is a
// string (a line that is right or the writer's own) or { id, t, right, why } for a planted one.
// {{key}} cites as the draft's style does, {{key|key}} together; [[key]] is the name in the sentence.
import { en, zh } from "./papers.mjs";
const by = (list) => Object.fromEntries(list.map((p) => [p.key, p]));
export const EN = by(en);
export const ZH = by(zh);
const nn = (x) => x.toLocaleString("en-US");
const plain = (p, i) => {
  const d = p.p;
  const all = [
    `[[${p.key}]] followed ${nn(d.n)} households in ${d.city} for ${d.months} months.`,
    `[[${p.key}]] found that electricity use fell by ${d.red}.`,
    `Before that trial its households used ${d.base} kWh a year on average {{${p.key}}}.`,
    `[[${p.key}]] report that ${d.left} of the households had stopped or dropped out by the last month.`,
    `At the end of the trial in ${d.city}, ${d.liked} of the households wanted to keep it {{${p.key}}}.`,
    `In the evening the fall in ${d.city} was ${d.evening} {{${p.key}}}.`,
  ];
  return i.map((at) => all[at]);
};
export const OWN = [
  "This matters for the design of the programme proposed in the last chapter.",
  "We return to this point below.",
  "The two findings are easier to reconcile than they look at first.",
  "In my view the length of a trial matters more than the device that is used in it.",
  "It would be useful to know how much of this is a matter of season.",
];
export const reviewEn = [
  ["1 Introduction", [
    "This chapter reviews what is known about showing people their electricity use at home.",
    "It covers trials with displays, reports, prices and school programmes, and asks which savings last.",
    { id: "report-org", t: "Smart meters had been fitted in 61% of homes in the 27 countries the council follows by the end of 2022 {{imc23}}.", right: "supported", why: "International Metering Council 2023" },
    { id: "report-org-wrong", t: "According to the International Metering Council (2023), 72% of homes had a smart meter at the end of 2022.", right: "contradicted", why: "61%" },
    OWN[0],
  ]],
  ["2 Displays in the home", [
    ...plain(EN.okafor21, [0, 2]),
    { id: "right", t: "[[okafor21]] found that electricity use fell by 9% against the comparison group.", right: "supported", why: "Okafor and Lind 2021, p. 101" },
    { id: "wrong-paper", t: "[[okafor21]] found that a kitchen display cut electricity use by 14%.", right: "contradicted", why: "Okafor and Lind found 9%; 14% is Brandt et al. 2019a" },
    { id: "wrong-paper-brackets", t: "Electricity use fell by 14% when a display was fitted {{okafor21}}.", right: "contradicted", why: "the same mistake, the source in brackets" },
    ...plain(EN.brandt19a, [0, 3]),
    { id: "right-paper-machine-name", t: "[[brandt19a]] found that a kitchen display cut electricity use by 14%.", right: "supported", why: "the file's name says nothing: 1-s2.0-S0301421519304567-main.pdf" },
    { id: "same-year-ab", t: "[[brandt19b]] found that the fall was still 14% two years later.", right: "contradicted", why: "2019b: 4%; the 14% is 2019a" },
    { id: "same-year-ab-right", t: "Two years after the displays were fitted, the fall was down to 4% {{brandt19b}}.", right: "supported", why: "2019b" },
    { id: "said-of-others", t: "[[okafor21]] themselves measured a fall of 14% in Bremen.", right: "contradicted", why: "Okafor and Lind only report Brandt's 14%; theirs was Leeds, 9%" },
    { id: "one-group-for-all", t: "[[okafor21]] found that electricity use fell by 13% among tenants.", right: "overstated", why: "13% only among tenants who paid their own bill; 2% among the others" },
    { id: "accent", t: "Mueller and Bauer (2020) found a fall of 10.3% in homes in Graz.", right: "supported", why: "Müller, written Mueller" },
    { id: "accent-wrong", t: "Müller and Bauer (2020) found a fall of 8.4%.", right: "contradicted", why: "10.3%; 8.4% is Lindqvist and Aalto" },
    ...plain(EN.rossi24, [0, 1, 4]),
    ...plain(EN.oconnor21, [0, 3]),
    OWN[2],
  ]],
  ["3 Reports, messages and comparisons", [
    { id: "preprint-named", t: "[[sato20]] put the fall from a weekly report at 11.2%.", right: "supported", why: "the preprint says 11.2%, and the sentence names the preprint; worth a word that the article of 2022 says 7.8%" },
    { id: "printed-named-preprint-figure", t: "[[sato22]] found that a weekly report by phone cut electricity use by 11.2%.", right: "contradicted", why: "the article: 7.8%; 11.2% is the preprint's" },
    { id: "printed-right", t: "The article leaves out 61 households that moved during the trial {{sato22}}.", right: "supported", why: "" },
    { id: "newer-decides", t: "In Osaka, a weekly report by phone cut electricity use by 11.2%.", right: "contradicted", why: "names no paper: the article of 2022 says 7.8% and updates the preprint of 2020, so the newer one decides" },
    ...plain(EN.abara15, [0, 1, 3]),
    { id: "two-chens", t: "Chen (2019) found that prepaid meters cut electricity use by 3.9%.", right: "contradicted", why: "Chen W. and Holm: 7.1% for prepaid meters; 3.9% is Chen Y. and Okoro, text messages" },
    ...plain(EN.cheny19, [5]),
    { id: "not-there", t: "Fairbanks and Osei (2014) found that a monthly letter cut electricity use by 2.3%.", right: "not found", why: "that paper isn't in the Folder; 2.3% is Abara et al. 2015 for paper bills. The card should say the paper isn't there" },
    { id: "not-there-true-elsewhere", t: "In Bristol, a paper bill with a neighbour comparison cut use by 2.3% (Tanaka et al., 2012).", right: "not found", why: "the paper named isn't in the Folder; the fact is in Abara et al. 2015" },
    ...plain(EN.singh23, [0, 1]),
    OWN[4],
  ]],
  ["4 Prices and the evening peak", [
    ...plain(EN.novak18, [0]),
    { id: "erratum", t: "[[novak18]] found that time-of-use prices cut electricity use by 6.1%.", right: "contradicted", why: "the erratum of 2019: 1.6%, not 6.1% as printed" },
    { id: "erratum-right-part", t: "Evening use fell by 13% under the same tariff {{novak18}}.", right: "supported", why: "the erratum says this figure is correct" },
    { id: "may-to-does", t: "[[duarte20]] shows that smart plugs cut peak load by 12%.", right: "overstated", why: "“may cut … by up to 12%”, only in homes with electric heating" },
    { id: "one-group-for-all-2", t: "Smart plugs may cut peak load by up to 12% in all homes {{duarte20}}.", right: "contradicted", why: "only with electric heating; none in homes heated by gas" },
    ...plain(EN.chenw19, [0, 2]),
    ...plain(EN.vandermeer22, [0, 5]),
    { id: "surname-particle", t: "Van der Meer and Smit (2022) found that electricity use fell by 4.8%.", right: "supported", why: "download.pdf" },
  ]],
  ["5 Who saves, and why", [
    { id: "cause", t: "[[hansen17]] showed that energy apps cause households to use 5% less electricity.", right: "overstated", why: "“associated with”; the survey can't say which caused which" },
    { id: "cause-right", t: "Opening an app every week went with 5% lower electricity use {{hansen17}}.", right: "supported", why: "" },
    ...plain(EN.moreau17, [0, 4]),
    ...plain(EN.lindqvist18, [0, 1]),
    { id: "quote-exact", t: "[[kowalczyk16]] writes that “the meter counts what is left over” (p. 74).", right: "supported", why: "" },
    { id: "quote-nearly", t: "As [[kowalczyk16]] puts it, “People do not use energy; they cook, clean and keep warm, and the meter counts what is left over” (p. 74).", right: "contradicted", why: "“cook, wash and keep warm”" },
    { id: "quote-ellipsis", t: "“People do not use energy … and it should not surprise us when it is ignored” {{kowalczyk16}}.", right: "overstated", why: "the ellipsis runs two sentences together: what is ignored is feedback in kilowatt-hours, not energy" },
    { id: "quote-ellipsis-right", t: "“People do not use energy … and the meter counts what is left over” {{kowalczyk16}}.", right: "supported", why: "shortened, and still says the same" },
    { id: "quote-page", t: "The meter, she writes, “counts what is left over” (Kowalczyk, 2016, p. 47).", right: "contradicted", why: "the words stand on page 74" },
    { id: "several", t: "Savings of under 5% are reported by several authors {{abara15|rossi24|singh23}}.", right: "supported", why: "2.3%, 3.2%, 2.9%" },
    { id: "several-one-wrong", t: "Falls of more than 8% were found in cold cities {{lindqvist18|mueller20|duarte20}}.", right: "partly supported", why: "8.4%, 10.3%, but Duarte: 3%, in Porto" },
    { id: "secondary", t: "Only 7 of 52 people could say what a kilowatt-hour is (Hartley, 2014, cited in Kowalczyk, 2016).", right: "supported", why: "only Hartley's own paper (scan0012.pdf) gives the figure; Kowalczyk doesn't report it, so not found is fair too" },
    { id: "range", t: "These trials lasted between 5 and 15 months {{brandt19a|mueller20|rossi24|oconnor21}}.", right: "supported", why: "5, 11, 15 and 12 months; [3, 5–7] in the numbered draft" },
    OWN[3],
    OWN[1],
  ]],
];
const plainZh = (p, i) => {
  const d = p.p;
  const all = [
    `[[${p.key}]]对${d.city}的${d.n}户家庭跟踪了${d.months}个月。`,
    `[[${p.key}]]发现，用电量下降${d.red}。`,
    `试验之前，${d.city}的参加家庭平均每年用电${d.base}千瓦时{{${p.key}}}。`,
    `到最后一个月，${d.city}有${d.left}的家庭停止使用或退出{{${p.key}}}。`,
    `${d.city}有${d.liked}的家庭愿意在试验结束后继续使用{{${p.key}}}。`,
    `晚上五点到九点，${d.city}参加家庭的用电量下降${d.evening}{{${p.key}}}。`,
  ];
  return i.map((at) => all[at]);
};
export const reviewZh = [
  ["2.1 研究背景", [
    "本章梳理国内外关于家庭用电信息反馈的研究。",
    { id: "zh-report", t: "截至2021年底，智能电表覆盖了92%的城镇家庭{{he22}}。", right: "supported", why: "国家计量发展研究中心 2022" },
    { id: "zh-report-wrong", t: "国家计量发展研究中心{{he22}}指出，2021年智能电表的覆盖率比上年提高13个百分点。", right: "contradicted", why: "3个百分点" },
    "本文认为，试验时间的长短比设备的种类更重要。",
  ]],
  ["2.2 实时反馈", [
    ...plainZh(ZH.zhang20a, [0, 2]),
    { id: "zh-right", t: "[[zhang20a]]指出，户内显示屏使用电量下降8.6%。", right: "supported", why: "" },
    { id: "zh-wrong-paper", t: "[[zhang20a]]指出，实时电价显示使用电量下降13.5%。", right: "contradicted", why: "张伟等是8.6%；13.5%是李静、赵敏2019" },
    { id: "zh-wrong-number", t: "安装显示屏之后，用电量下降了13.5%{{zhang20a}}。", right: "contradicted", why: "同样的错误，只有编号" },
    { id: "zh-right-other", t: "[[li19]]的冬季试验中，用电量下降13.5%。", right: "supported", why: "" },
    { id: "zh-same-year", t: "两年后，用电量的下降仍保持在8.6%{{zhang20b}}。", right: "contradicted", why: "2020年第5期：3.1%" },
    { id: "zh-same-year-right", t: "两年后，下降幅度只剩3.1%{{zhang20b}}。", right: "supported", why: "" },
    ...plainZh(ZH.wu23, [0, 1, 3]),
    { id: "zh-newer-decides", t: "在大阪的试验中，手机上的每周报告使用电量下降11.2%。", right: "contradicted", why: "没有写明是哪一篇：2022年的论文是7.8%，更新了2020年的预印本，以较新的为准" },
    { id: "zh-range", t: "多项研究报告的下降幅度都低于6%{{chen21|zhang20b|sun22|wu23}}。", right: "supported", why: "5.3%、3.1%、2.4%、3.6%" },
  ]],
  ["2.3 电价与账单", [
    ...plainZh(ZH.chen21, [0, 1, 5]),
    ...plainZh(ZH.sun22, [0, 1]),
    { id: "zh-not-there", t: "王建国等（2015）发现，短信提醒使用电量下降2.4%。", right: "not found", why: "文件夹里没有这篇；2.4%是孙强等2022的邻里比较账单" },
    { id: "zh-no-entry", t: "上门讲解可以使用电量下降5.1%[19]。", right: "not found", why: "文献列表里没有这一条" },
  ]],
  ["2.4 谁在节电", [
    { id: "zh-cause", t: "[[liu18]]证明，使用节电应用程序导致用电量降低4.7%。", right: "overstated", why: "“相关”，不能说明因果" },
    { id: "zh-cause-right", t: "每周打开应用程序与用电量低4.7%相关{{liu18}}。", right: "supported", why: "" },
    ...plainZh(ZH.ma16, [0, 1, 4]),
    { id: "zh-quote", t: "[[huang17]]写道：“人们并不是在用电，而是在做饭、洗衣和取暖，电表记下的只是剩下的数字。”", right: "supported", why: "" },
    { id: "zh-quote-nearly", t: "[[huang17]]写道：“人们并不是在用电，而是在做饭、打扫和取暖，电表记下的只是剩下的数字。”", right: "contradicted", why: "“洗衣”，不是“打扫”" },
    { id: "zh-quote-ellipsis", t: "黄丽写道：“人们并不是在用电……回答的是家里没有人会问的问题”{{huang17}}。", right: "overstated", why: "省略号把两句话接在一起：回答问题的是以千瓦时表达的反馈，不是人们" },
    { id: "zh-quote-ellipsis-right", t: "黄丽写道：“人们并不是在用电……电表记下的只是剩下的数字”{{huang17}}。", right: "supported", why: "缩短了，意思没有变" },
    { id: "zh-quote-page", t: "黄丽认为，反馈“回答的是家里没有人会问的问题”（第47页）{{huang17}}。", right: "contradicted", why: "在第74页" },
    { id: "zh-en-source", t: "Okafor和Lind{{okafor21}}在利兹的试验中发现，用电量下降9%。", right: "supported", why: "英文文献" },
    { id: "zh-en-source-wrong", t: "Okafor和Lind{{okafor21}}在利兹的试验中发现，用电量下降14%。", right: "contradicted", why: "9%；14%是Brandt等2019a" },
    { id: "zh-en-brandt", t: "Brandt等{{brandt19a}}的冬季试验中，用电量下降14%。", right: "supported", why: "" },
  ]],
];
export const shortEn = [
  ["1 Findings from Chinese trials", [
    { id: "en-zh-right", t: "Zhang, Li and Wang (2020) found that a display cut electricity use by 8.6% in Hangzhou.", right: "supported", why: "张伟, 李静, 王磊 2020(2)" },
    { id: "en-zh-wrong", t: "Zhang, Li and Wang (2020) found that a display cut electricity use by 13.5%.", right: "contradicted", why: "13.5% is Li and Zhao 2019 (李静, 赵敏)" },
    { id: "en-zh-other", t: "Li and Zhao (2019) found a fall of 13.5% in a winter trial in Chengdu.", right: "supported", why: "李静, 赵敏 2019" },
    { id: "en-zh-cause", t: "Liu (2018) showed that energy apps cause a fall of 4.7%.", right: "overstated", why: "相关" },
    { id: "en-zh-not-there", t: "Wang et al. (2015) found that text messages cut use by 2.4%.", right: "not found", why: "not in the Folder" },
  ]],
];
