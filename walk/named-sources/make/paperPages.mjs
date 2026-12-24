// Each paper's printed pages, as lists of paragraphs.
import { en, zh } from "./papers.mjs";
const n = (x) => x.toLocaleString("en-US");
export const short = (p) => {
  const f = p.authors.map((x) => x.family ?? x.literal);
  return f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} and ${f[1]}` : `${f[0]} et al.`;
};
export const entryEn = (p) => {
  const names = p.authors.map((x) => (x.literal ? x.literal : `${x.family}, ${x.given[0]}.`));
  const by = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")}, & ${names.at(-1)}`;
  const where = p.arxiv ? `arXiv:${p.arxiv}` : p.vol ? `${p.journal}, ${p.vol}(${p.no}), ${p.first}–${p.first + 3}` : p.journal === "Report" ? "Geneva: International Metering Council" : p.journal;
  return `${by}${by.endsWith(".") ? "" : "."} (${p.year}${p.suffix ?? ""}). ${p.title}. ${where}.`;
};
export const entryZh = (p) => `${p.authors.slice(0, 3).map((x) => x.literal).join(", ")}. ${p.title}[${p.journal === "报告" ? "R" : "J"}]. ${p.journal === "报告" ? "北京: 国家计量发展研究中心" : p.journal}, ${p.year}${p.no ? `(${p.no}): ${p.first}-${p.first + 3}` : ""}.`;
const SETTING = [
  (p) => `Most homes learn what electricity costs them once a month or less, long after the kettle, the oven and the dryer have been switched off. The idea behind ${p.p.device} is simple: people who see their use as it happens can act on it.`,
  () => "Whether they do is less certain. Trials differ in length, in season and in the homes that agree to take part, and many report only the average. A tenant who pays through the rent has little reason to look at a number on the wall, while a family with an electric boiler may save a good deal in a week.",
  () => "Earlier work has also been unclear about what is compared with what. Some trials set the homes against their own past, some against a group without a device, and a few against a national average. We compare with a group drawn at random from the same streets.",
];
function pagesEn(p) {
  if (p.only) return [[...p.only]];
  const d = p.p;
  if (p.interviews)
    return [
      [`# Abstract`, `We spoke with ${d.n} people in ${d.city} about their homes, their habits and their electricity bills over ${d.months} months.`, `# 1 Introduction`, SETTING[1](), "We were less interested in how much people use than in what they think they are doing when they use it."],
      ["# 2 The interviews", `The ${d.n} interviews took place at home and lasted about an hour. Each was recorded and typed up. Two readers marked every passage in which a person spoke of cost, of comfort or of the meter.`, "Nobody was shown a figure before the talk, and nobody was told what the study hoped to find.", "Those who took part ranged from 19 to 84 years old. A third lived alone."],
      ["# 3 What people said", "Cost came up in almost every talk, but late. Most people began with the rooms they heat, the children who leave lights on, and the washing.", "The bill was spoken of as weather: something that arrives and has to be borne."],
      ["# 4 Discussion", p.extra.discussion, "We do not claim that these homes stand for all homes in the city."],
    ];
  if (p.survey)
    return [
      ["# Abstract", `We asked ${n(d.n)} homes in ${d.city} about their electricity and whether they use ${d.device}.`, "# 1 Introduction", ...SETTING.slice(1).map((f) => f(p))],
      ["# 2 The survey", `The questions went to ${n(d.n)} homes in one month. We matched the answers to meter readings with the consent of each home. The average home used ${d.base} kWh a year.`, `Of those with the app, ${d.liked} opened it every week.`],
      ["# 3 Results", p.extra.results, `The difference was larger in the evening, at ${d.evening}.`],
      ["# 4 Discussion", p.extra.discussion, "A trial that gives the app to some homes and not to others would settle the question."],
    ];
  return [
    ["# Abstract", `We gave ${d.device} to homes in ${d.city} and followed ${n(d.n)} households for ${d.months} months. Electricity use fell by ${d.red} against the comparison group.`, "# 1 Introduction", ...SETTING.map((f) => f(p)), p.extra.intro].filter(Boolean),
    ["# 2 Methods", `The trial ran in ${d.city} for ${d.months} months. Of the homes we wrote to, ${n(d.n)} agreed and were followed to the end. Before the trial they used ${d.base} kWh a year on average.`, `By the last month ${d.left} of the households had stopped using it or had dropped out.`, p.extra.methods, "Meter readings came from the supplier every half hour. We left out weeks in which a home was empty, and we tested the result with and without them.", "The comparison group got the same letters and the same visits, but nothing was fitted."].filter(Boolean),
    ["# 3 Results", `Electricity use fell by ${d.red} over the trial. Between five and nine in the evening it fell by ${d.evening}.`, p.extra.results, `At the end, ${d.liked} of the households said they would like to keep it.`, "The result does not depend on the size of the home. Homes with children saved about as much as homes without."].filter(Boolean),
    ["# 4 Discussion", p.extra.discussion, `The saving in ${d.city} came mostly from small acts: lights, standby and shorter drying times. We saw little sign that people bought new appliances.`, "Our homes agreed to take part, and people who agree to a trial of this kind may care more about electricity than others do."].filter(Boolean),
  ];
}
const SHEZHI = [
  "多数家庭每月甚至更久才知道一次自己用了多少电，那时水壶、烤箱和烘干机早已关掉。让人们在用电的同时看到用电量，他们就有可能采取行动。",
  "人们是否真的会这样做，并不确定。各项试验的时间、季节和参加的家庭都不一样，许多试验只报告平均数。电费包含在房租里的租户，没有理由去看墙上的数字；而使用电热水器的家庭，一周就能省下不少。",
  "以往的研究也常常没有说明拿什么和什么相比。有的把家庭与它们自己的过去相比，有的与没有设备的家庭相比。本文与同一街区随机抽取的对照组相比。",
];
function pagesZh(p) {
  if (p.only) return [[...p.only]];
  const d = p.p;
  if (p.interviews)
    return [
      ["# 摘要", `本文用${d.months}个月访谈了${d.city}的${d.n}位居民，谈他们的家、习惯和电费单。`, "# 1 引言", SHEZHI[1]],
      ["# 2 访谈", `${d.n}次访谈都在受访者家中进行，每次约一小时，全程录音并整理成文字。`, "访谈开始前，我们没有给受访者看任何数字。"],
      ["# 3 人们怎么说", "几乎每次访谈都会谈到花费，但总是谈得很晚。多数人先说起取暖的房间、不关灯的孩子和要洗的衣服。"],
      ["# 4 讨论", p.extra.discussion, "我们并不认为这些家庭能够代表全市的家庭。"],
    ];
  if (p.survey)
    return [
      ["# 摘要", `本文调查了${d.city}${d.n}户家庭的用电情况，以及他们是否使用${d.device}。`, "# 1 引言", ...SHEZHI.slice(1)],
      ["# 2 问卷", `问卷在一个月内发给${d.n}户家庭。经每户同意，我们把回答与电表读数对应起来。平均每户每年用电${d.base}千瓦时。`, `使用应用程序的家庭中，${d.liked}每周都会打开它。`],
      ["# 3 结果", p.extra.results],
      ["# 4 讨论", p.extra.discussion],
    ];
  return [
    ["# 摘要", `我们为${d.city}的家庭提供${d.device}，对${d.n}户家庭跟踪了${d.months}个月。与对照组相比，用电量下降${d.red}。`, "# 1 引言", ...SHEZHI, p.extra.intro].filter(Boolean),
    ["# 2 方法", `试验在${d.city}进行，为期${d.months}个月，${d.n}户家庭参加到最后。试验之前，每户平均每年用电${d.base}千瓦时。`, `到最后一个月，有${d.left}的家庭停止使用或退出。`, "电表读数由供电公司每半小时提供一次。无人在家的星期不计入。"],
    ["# 3 结果", `试验期间用电量下降${d.red}。晚上五点到九点，用电量下降${d.evening}。`, `试验结束时，${d.liked}的家庭表示愿意继续使用。`, "结果与住房面积无关。有孩子的家庭与没有孩子的家庭节省的比例差不多。"],
    ["# 4 讨论", `${d.city}家庭节省的电主要来自小事：关灯、拔掉待机的电器、缩短烘干时间。`, "参加试验的家庭是自愿的，他们可能比其他家庭更关心用电。"],
  ];
}
const html = (t) => t.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export function paperHtml(p, chinese) {
  const pages = chinese ? pagesZh(p) : pagesEn(p);
  const others = (chinese ? zh : en).filter((x) => x.year < p.year && !x.only).slice(0, 5);
  if (!p.only) pages.push([chinese ? "# 参考文献" : "# References", ...others.map((x, i) => (chinese ? `[${i + 1}] ${entryZh(x)}` : entryEn(x)))]);
  const by = p.authors.map((x) => x.literal ?? `${x.given} ${x.family}`);
  const authors = chinese ? by.join("，") : by.length > 1 ? `${by.slice(0, -1).join(", ")} and ${by.at(-1)}` : by[0];
  const head = p.arxiv ? `arXiv:${p.arxiv}v1 [econ.GN] 10 Mar ${p.year}` : chinese ? `${p.journal} ${p.year}年${p.no ? ` 第${p.no}期` : ""}` : p.vol ? `${p.journal} ${p.vol}(${p.no}), ${p.year}` : `${p.authors[0].literal} · ${p.year}`;
  return `<!doctype html><html lang="${chinese ? "zh-CN" : "en"}"><meta charset="utf-8"><title>${html(p.first % 2 ? p.title : "Microsoft Word - manuscript.docx")}</title><style>@page{size:A4;margin:0}body{margin:0;font:11pt/1.5 ${chinese ? '"Songti SC"' : '"Times New Roman"'},serif}section{box-sizing:border-box;width:210mm;height:296mm;padding:16mm 24mm;position:relative;break-after:page}header{font-size:9pt;margin-bottom:8mm}footer{position:absolute;bottom:12mm;left:0;right:0;text-align:center;font-size:9pt}h1{font-size:19pt;line-height:1.25;margin:0 0 4mm}h2{font-size:12.5pt;margin:5mm 0 2mm}.by{font-size:12pt;margin-bottom:6mm}p{margin:0 0 3mm;text-align:${chinese ? "left" : "justify"}}</style>${pages
    .map((page, i) => `<section><header>${html(head)}</header>${i === 0 ? `<h1>${html(p.title)}</h1><div class="by">${html(authors)}</div>` : ""}${page.map((t) => (t.startsWith("# ") ? `<h2>${html(t.slice(2))}</h2>` : `<p>${html(t)}</p>`)).join("")}<footer>${p.first + i}</footer></section>`)
    .join("")}</html>`;
}
export { en, zh };
