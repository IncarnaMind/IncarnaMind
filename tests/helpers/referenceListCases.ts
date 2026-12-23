/**
 * The case table of a reference list's two readings (#4244), in English and Simplified Chinese:
 * each row's lines under a heading, the lines the reference check looks up, as main read them, and
 * the lines a file's Check leaves out of its sentences when its model names every Block.
 */
export type ListCase = readonly [
  name: string,
  title: string,
  lines: readonly string[],
  lookedUp: readonly number[],
  leftOut: readonly number[],
];

export const A =
  "Aldridge, A. (2001). Coastal sediment record. Journal of Maritime Studies, 14(2), 45-62.";
export const B = "Bhatia, B. (2004). Harbour dredging survey. Ocean Journal, 8(1), 10-22.";
export const ZA = "张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.";
export const ZB = "王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.";
export const RECOMMENDATION = "Recommendation: upgrade shore power at Berth 1 in 2026.";
export const ZH_RECOMMENDATION = "建议：明年为一号泊位升级岸电设备。";
const COLE = "Cole, M. (2019). Widgets and the tide. Ocean Press.";
const LEAD_IN = "The sources below were checked against the 2025 maritime register.";
const ZH_LEAD_IN = "以下文献均已与 2025 年海事登记册核对。";
/** The paper of the reference check's smoke spec, as it prints its list. */
const PAPER = [
  "Hochreiter, S., & Schmidhuber, J. (1997). Long short-term memory. Neural Computation.",
  "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature. doi:10.1038/nature14539.",
  "Marlowe, T. (2019). Quantum gradient folding in recurrent attention lattices. J. Imagined Results, 4.",
  "Brown, T., et al. (2020). Language models are few-shot learners. Advances in NeurIPS, 33.",
];
/** Sentences that name an author and a year: the first four from the PR, the others from its reviews. */
const SENTENCES = [
  "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
  "J. Smith reviewed the harbour data for 2025 and found 511 calls at Berth 1.",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
  "Smith, J. reviewed the 2025 harbour data and found 511 calls at Berth 1.",
  "Smith, J. et al. (2025) reported that 511 vessels called at Berth 1.",
  "J. Smith and K. Jones (2025) reported that 511 vessels called at Berth 1.",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1. Further calls are expected in 2026.",
  "Smith, J. (2025) reported approx. 511 vessels called at Berth 1.",
  "Smith, J. 2025. Reported that 511 vessels called at Berth 1.",
  "J. Smith reported that 511 vessels called at Berth 1 in 2025. Further calls are expected in 2026.",
  "Smith, J. reviewed the 2025 harbour data. Further calls are expected in 2026.",
  "J. Smith and K. Jones reported in 2025 that 511 vessels called at Berth 1.",
  "Smith, J. et al. reported in 2025 that 511 vessels called at Berth 1.",
  "J. Smith and K. Jones reported 511 vessels in 2025. Berth 2 was dredged in May.",
  "J. Smith and K. Jones reported approx. 511 vessels in 2025.",
  "J. Smith reported in 2025 that 511 vessels called at Berth 1 (see doi:10.5555/harbour.2025).",
  "Smith, J. (2025) reported that 511 vessels called at Berth 1 (arXiv:2501.00001).",
];
const ZH_SENTENCES = [
  "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。",
  "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。此后船只数量有所下降。预计 2026 年将继续增长。",
  "张三, 李四 2025 年报告称 511 艘船停靠一号泊位。此后船只数量有所下降。预计 2026 年将继续增长。",
  "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位，详见 arXiv:2501.00001。",
];
const LATER = "李四, 王五 (2024) 发现二号泊位的疏浚已于五月完成。";

/** Entries in each style the reference check reads: looked up as before, left out where their shape is an entry's. */
export const ENTRY_CASES: readonly ListCase[] = [
  [
    "APA",
    "References",
    [A, "Bhatia, B. (2004). Harbour dredging survey. Ocean Press."],
    [0, 1],
    [0, 1],
  ],
  [
    "Harvard",
    "References",
    [
      "Aldridge, A. (2001) 'Coastal sediment record', Journal of Maritime Studies, 14(2), 45-62.",
      "Bhatia, B. (2004) Harbour dredging survey. London: Ocean Press.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "MLA, its year last, a one-word title too",
    "Works Cited",
    [
      'Aldridge, Anne. "Coastal Sediment Record." Journal of Maritime Studies, vol. 14, no. 2, 2001, pp. 45-62.',
      "Bhatia, Bina. Harbour Dredging Survey. Ocean Press, 2004.",
      "Cole, Mara. Tides. Ocean Press, 2019.",
    ],
    [0, 1, 2],
    [0, 1, 2],
  ],
  [
    "Chicago notes and bibliography",
    "Bibliography",
    [
      'Aldridge, Anne. "Coastal Sediment Record." Journal of Maritime Studies 14, no. 2 (2001): 45-62.',
      "Bhatia, Bina. Harbour Dredging Survey. London: Ocean Press, 2004.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Chicago author-date, a bare year and n.d.",
    "References",
    [
      "Aldridge, Anne. 2001. Coastal Sediment Record. Maritime Press.",
      "Baker, Lena. n.d. A Field Guide to Coastal Widgets. Widget Society.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Vancouver without numbers",
    "References",
    [
      "Aldridge A, Bhatia B. Coastal sediment record. J Marit Stud. 2001;14(2):45-62.",
      "Cole M. Widgets and the tide. Mar Geol. 2019;3(2):5-9.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "GB/T 7714 without numbers, in English",
    "References",
    [
      "ALDRIDGE A, BHATIA B. Coastal sediment record[J]. Journal of Maritime Studies, 2001, 14(2): 45-62.",
      "COLE M. Widgets and the tide[M]. London: Ocean Press, 2019.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "GB/T 7714 without numbers, in Chinese",
    "参考文献",
    [ZA, ZB, "赵六，钱七．青港岸电设备调查[J]．港口工程，2021，5(1)：20-28．"],
    [0, 1, 2],
    [0, 1, 2],
  ],
  [
    "a book with only a publisher, and theses",
    "References",
    [
      "Aldridge, A. (2001). Coastal sediment record. Maritime Press.",
      "Bhatia, B. (2004). Harbour dredging survey [Doctoral dissertation, University of Plymouth].",
      "张三. 海岸小部件研究[D]. 青岛: 中国海洋大学, 2019.",
    ],
    [0, 1, 2],
    [0, 1, 2],
  ],
  [
    "web pages, which are not looked up, and a preprint alone",
    "References",
    [
      "World Health Organization. (2021). Air quality guidelines. https://www.who.int/publications/i/item/9789240034228. Accessed 3 May 2024.",
      "国家统计局. 2023年国民经济和社会发展统计公报[EB/OL]. (2024-02-29)[2024-05-03]. https://www.stats.gov.cn/sj/zxfb/202402/t20240228_1947915.html.",
      "Kingma, D. P., & Ba, J. (2014). Adam: A method for stochastic optimization. arXiv:1412.6980.",
    ],
    [2],
    [],
  ],
  [
    "no year",
    "References",
    [
      "Aldridge, A. (n.d.). Coastal sediment record. Maritime Press.",
      "Bhatia, B. (in press). Harbour dredging survey. Ocean Journal.",
      "张三. 海岸小部件研究[J]. 海洋科学, 待刊.",
    ],
    [0, 1, 2],
    [0, 1, 2],
  ],
  ["the smoke spec's paper", "References", PAPER, [0, 1, 2, 3], [0, 1, 2, 3]],
  ["numbers skipped", "References", [`1. ${A}`, `2. ${B}`, `4. ${COLE}`], [0, 1, 2], [0, 1, 2]],
  [
    "a number repeated",
    "References",
    [`[1] ${A}`, `[2] ${B}`, `[2] ${COLE}`],
    [0, 1, 2],
    [0, 1, 2],
  ],
  [
    "numbers skipped, in Chinese",
    "参考文献",
    [`[1] ${ZA}`, `[2] ${ZB}`, "[4] 赵六. 青港岸电设备调查[J]. 港口工程, 2021, 5(1): 20-28."],
    [0, 1, 2],
    [0, 1, 2],
  ],
  [
    "an entry wrapped onto a second line",
    "References",
    [
      "Cole, M. (2019). Widgets and the tide. In: Maritime Studies. Berlin:",
      "Springer,",
      "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
    ],
    [0, 2],
    [0, 1, 2],
  ],
  [
    "authors on a line of their own",
    "References",
    [
      "Aldridge, A., Bhatia, B. and Cole, M.",
      "(2001). Coastal sediment record. Maritime Press.",
      B,
    ],
    [0, 2],
    [0, 1, 2],
  ],
  [
    "a numbered entry wrapped onto a second line",
    "References",
    [
      "[1] Aldridge, A. (2001). Coastal sediment record.",
      "Journal of Maritime Studies, 14(2), 45-62.",
      `[2] ${B}`,
    ],
    [0, 2],
    [0, 1, 2],
  ],
  [
    "titles that end in a question mark",
    "References",
    [
      "Aldridge, A. (2001). Does coastal sediment shift? Journal of Maritime Studies, 14(2), 45-62.",
      "Vaswani, A., Shazeer, N., & Parmar, N. (2017). Attention: Is it all you need? Advances in NeurIPS, 30.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "titles that end in an exclamation mark",
    "References",
    [
      "Aldridge, A. (2001). Harbour dredging works! Ocean Journal, 8(1), 10-22.",
      "Bhatia, B. (2004). Stop the tide! Maritime Press, 14(2), 45-62.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "titles that end in a question mark, in Chinese",
    "参考文献",
    [
      "张三, 李四 (2019). 海岸小部件如何分布？海洋科学, 12(3): 1-10.",
      "王五. 什么是机器学习？北京: 海洋出版社, 2020.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Harvard with commas between its parts, looked up and checked as sentences",
    "References",
    [
      "Aldridge, A., 2001, Coastal sediment transport, Journal of Maritime Studies, 14(2), 45-62.",
      "Bhatia, B. (2004), Harbour dredging survey, Ocean Journal, 8(1), 10-22.",
      "Aldridge, A. and Bhatia, B. (2001) Coastal sediment transport, Journal of Maritime Studies 14(2): 45-62.",
    ],
    [0, 1, 2],
    [],
  ],
  [
    "Chinese with commas between its parts, looked up and checked as sentences",
    "参考文献",
    ["周志华. 机器学习, 清华大学出版社, 2016.", "周志华, 机器学习, 清华大学出版社, 2016."],
    [0, 1],
    [],
  ],
  [
    "a colon between title and publisher, looked up and checked as a sentence",
    "References",
    ["Aldridge, A. (2001). Coastal sediment record: Maritime Press.", B],
    [0, 1],
    [],
  ],
  [
    "a PDF's full stops without a space, looked up and checked as a sentence",
    "References",
    ["Aldridge, A. (2001).Coastal sediment record.Journal of Maritime Studies, 14(2), 45-62.", B],
    [0, 1],
    [],
  ],
  [
    "1. among [2] and [3], looked up and checked as a sentence",
    "References",
    [`1. ${A}`, `[2] ${B}`, `[3] ${COLE}`],
    [0, 1, 2],
    [1, 2],
  ],
  [
    "an entry wrapped onto a line that starts like a sentence, as before",
    "References",
    [
      "Aldridge, A. (2001). Coastal sediment record.",
      "Journal of Maritime Studies, 14(2), 45-62.",
      B,
    ],
    [0],
    [],
  ],
  [
    "a Chinese entry wrapped onto a line that starts like an entry",
    "参考文献",
    ["张三, 李四. 海岸小部件的分布研究[J].", "海洋科学, 2019, 12(3): 1-10.", ZB],
    [0, 1, 2],
    [],
  ],
  [
    "unnumbered IEEE, a quoted title",
    "References",
    [
      'A. Aldridge, "Coastal sediment record," J. Marit. Stud., vol. 14, no. 2, pp. 45-62, 2001.',
      'B. Bhatia, "Harbour dredging survey," Ocean Journal, vol. 8, no. 1, pp. 10-22, 2004.',
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Nature and Science, et al. and the year last",
    "References",
    [
      "Aldridge, A. et al. Coastal sediment record. Nature 409, 45-62 (2001).",
      "Bhatia, B. et al. Harbour dredging survey. Science 312, 10-22 (2004).",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Springer LNCS, a colon after the initials",
    "References",
    [
      "Schmidhuber, J.: Long short-term memory. Neural Computation 9(8), 1735-1780 (1997).",
      "van der Maaten, L., Hinton, G.: Visualizing data using t-SNE. JMLR 9, 2579-2605 (2008).",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "ACS",
    "References",
    [
      "Aldridge, A.; Bhatia, B. Coastal Sediment Record. J. Marit. Stud. 2001, 14 (2), 45-62.",
      "Cole, M.; Diaz, D. Harbour Dredging Survey. Ocean J. 2004, 8 (1), 10-22.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "AMA, a one-word journal, one author",
    "References",
    [
      "Aldridge A, Bhatia B. Coastal sediment record. Nature. 2001;14(2):45-62.",
      "Cole M. Harbour dredging survey. Science. 2004;8(1):10-22.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Chicago notes and bibliography, question-mark titles",
    "Bibliography",
    [
      'Aldridge, Anne. "Does Coastal Sediment Shift?" Journal of Maritime Studies 14, no. 2 (2001): 45-62.',
      'Bhatia, Bina. "Why Do Harbours Silted Up?" Ocean Journal 8, no. 1 (2004): 10-22.',
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "APA with an edition",
    "References",
    [
      "Aldridge, A. (2001). Coastal sediment record (2nd ed.). Maritime Press.",
      "Bhatia, B. (2004). Harbour dredging survey (3rd ed.). Ocean Press.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "APA, books with a subtitle",
    "References",
    [
      "Aldridge, A. (2001). Coastal sediment: A global record. Maritime Press.",
      "Bhatia, B. (2004). Harbour dredging: Methods and results. Ocean Press.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "a PDF's APA entry, its DOI on the next line",
    "References",
    [
      "Aldridge, A. (2001). Does coastal sediment shift? Maritime Press.",
      "https://doi.org/10.5555/jms.2001.1",
      B,
    ],
    [0, 2],
    [0, 1, 2],
  ],
  [
    "accented names",
    "References",
    [
      "Müller, K.-R., & Rätsch, G. (2001). An introduction to kernel-based learning. IEEE Trans. Neural Netw., 12(2), 181-201.",
      "Léon, P., & Café, M. (2004). Étude côtière. Presses Universitaires, 8(1), 10-22.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "organisations as authors, no full stop before the year",
    "References",
    [
      "World Health Organization (2020). Global report on ports. Geneva: WHO Press.",
      "International Maritime Organization (2021). Harbour safety review. London: IMO Press.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "APA, one-word titles and journals",
    "References",
    [
      "Aldridge, A. (2001). Tides. Nature, 409, 45-62.",
      "Bhatia, B. (2004). Dredging. Science, 312, 10-22.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "Harvard, a comma inside and outside the quotes",
    "References",
    [
      "Aldridge, A. (2001) 'Coastal sediment record,' Journal of Maritime Studies, 14(2), 45-62.",
      "Bhatia, B. (2004) 'Harbour dredging survey', Ocean Journal, 8(1), 10-22.",
    ],
    [0, 1],
    [0, 1],
  ],
  [
    "GB/T 7714, English titles and no [J]",
    "参考文献",
    [
      "张三, 李四. Coastal sediment record. 海洋科学, 2019, 12(3): 1-10.",
      "王五. Harbour dredging survey. 港口工程, 2020, 5(1): 20-28.",
    ],
    [0, 1],
    [0, 1],
  ],
];

const after = (entries: readonly string[], title: string) => (sentence: string) =>
  [`after two entries: ${sentence}`, title, [...entries, sentence], [0, 1, 2], [0, 1]] as const;
const alone = (title: string) => (sentence: string, at: number, all: readonly string[]) =>
  [`alone: ${sentence}`, title, [sentence, all[(at + 1) % all.length] ?? ""], [0, 1], []] as const;

/** A full name with a middle initial, shaped as a one-author AMA entry is: the model's answer tells it. */
const MIDDLE_INITIAL = [
  "John A. Smith reported that 511 vessels called at Berth 1 in 2025. Berth 2 dredging finished in May.",
  "John A. Smith reported approx. 511 vessels called at Berth 1 in 2025.",
];

/** Sentences with an entry's shape: looked up as before, left out only when the model names them. */
export const MODEL_CASES: readonly ListCase[] = [
  ...MIDDLE_INITIAL.map(
    (sentence) =>
      [
        `after two entries: ${sentence}`,
        "References",
        [A, B, sentence],
        [0, 1, 2],
        [0, 1, 2],
      ] as const,
  ),
  ...MIDDLE_INITIAL.map(
    (sentence, at, all) =>
      [
        `alone: ${sentence}`,
        "Literature",
        [sentence, all[(at + 1) % all.length] ?? ""],
        [0, 1],
        [0, 1],
      ] as const,
  ),
];

/** Lines that aren't entries: looked up as before where main's reading took them, never left out. */
export const SENTENCE_CASES: readonly ListCase[] = [
  ...SENTENCES.map(after([A, B], "References")),
  ...ZH_SENTENCES.map(after([ZA, ZB], "参考文献")),
  ...SENTENCES.map(alone("Literature")),
  ...[...ZH_SENTENCES, LATER].map(alone("参考文献")),
  [
    "a line leading into the list",
    "References",
    [LEAD_IN, `[1] ${A}`, `[2] ${B}`],
    [0, 1, 2],
    [1, 2],
  ],
  ["a line leading into no list", "References", [LEAD_IN], [0], []],
  [
    "a line leading into the list, in Chinese",
    "参考文献",
    [ZH_LEAD_IN, `[1] ${ZA}`, `[2] ${ZB}`],
    [0, 1, 2],
    [1, 2],
  ],
  [
    "a numbered line out of the list's numbering",
    "References",
    [`[1] ${A}`, `[2] ${B}`, `1. ${RECOMMENDATION}`],
    [0, 1, 2],
    [0, 1],
  ],
  [
    "a numbered line out of the list's numbering, in Chinese",
    "参考文献",
    [`[1] ${ZA}`, `[2] ${ZB}`, `1. ${ZH_RECOMMENDATION}`],
    [0, 1, 2],
    [0, 1],
  ],
];

/** Sentences a paragraph of their own between two entries holds, some ending as an entry does: none is part of one. */
export const BETWEEN = [
  RECOMMENDATION,
  "Recommendation: upgrade shore power at Berth 1 next year.",
  "We recommend upgrading shore power at Berth 1 next year.",
  "this result supports upgrading shore power at Berth 1 next year.",
  "Dredging at Berth 2 finished in June.",
  "Sea levels at Berth 1 rose 4 cm in 2025.",
  "The new quay opened on May 5, 2025.",
  "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.",
  "Yes.",
  "Revenue.",
  "Conclusion",
  "ท่าเรือรับเรือ 511 ลำในปี 2025.",
  "부산항은 2025년에 511척의 선박을 받았다.",
  "Our figures are on pp. 45-62.",
  "Calls at Berth 1 rose by a third, 2023-2025.",
  "See also doi:10.1000/xyz123.",
  "See https://example.org/plan.",
  "Thanks to Maritime Press and Springer.",
  "Rotterdam, Hamburg and Antwerp.",
  "No.",
] as const;
export const ZH_BETWEEN = [
  ZH_RECOMMENDATION,
  "我们认为青港明年应当升级岸电设备。",
  "张三报告称 2025 年有 511 艘船停靠一号泊位。",
  "二号泊位的疏浚已于五月完成.",
  "是。",
  "收入。",
  "结论",
  "这些数字由海洋出版社, 2020.",
  "一号泊位接待了 511 艘船, 2023-2025.",
  "建议见 https://example.org/plan",
] as const;

/** What an entry broken over two paragraphs goes on into: the first, then the second. */
export const WRAPPED: readonly (readonly [first: string, rest: string])[] = [
  ["Aldridge, A. (2001). Coastal sediment record.", "Journal of Maritime Studies, 14(2), 45-62."],
  ["Aldridge, A. (2001). Coastal sediment record.", "journal of maritime studies, 14(2), 45-62."],
  ["Aldridge, A. (2001). Coastal sediment record.", "Maritime Press."],
  ["Aldridge, A. (2001). Coastal sediment record.", "Ocean Science. doi:10.5555/winter.2021"],
  ["Aldridge, A. (2001). Coastal sediment record.", "https://doi.org/10.5555/jms.2001.1"],
  ["Aldridge, A. (2001). Coastal sediment record.", "The Harbour Times, May 5, 2001."],
  ["Aldridge, A. (2001). Coastal sediment record. In: Maritime Studies. Berlin:", "Springer."],
  ["Aldridge, A. (2001). Coastal sediment record. In: Journal of Maritime", "Springer,"],
  ["Aldridge, A. and Bhatia, B.", "(2001). Coastal sediment record. Maritime Press."],
  [
    "Szegedy, C. and Wojna, Z.",
    "Rethinking the inception architecture. CoRR, abs/1512.00567, 2015.",
  ],
  ["Vaswani, A. et al. (2017). Attention is all", "you need. Advances in NeurIPS, 30, 5998-6008."],
  [
    "Zhu M, Chen W. Fast widget counting. In Proceedings of the",
    "51st Annual Meeting of the Widget Society, pages 434–443, August 2013.",
  ],
  [
    "Ellis, R. (2014). Widget memory. Neural Netw., 61, 85–117. doi:10.1016/j.neunet.",
    "2014.09.003",
  ],
  ["张三, 李四. 海岸小部件的分布研究[J].", "海洋科学, 2019, 12(3): 1-10."],
  ["王五. 小部件与潮汐[M]. 北京:", "海洋出版社, 2020."],
];
