/**
 * The `split-blocks` file of the `check-references` shape (#4244), with what a right answer gives:
 * reference-list Blocks that hold a real entry and a numbered sentence (the entry first, or the
 * sentence first), a Block that holds two real entries, and an ordinary list; in English also two
 * sentences written like an entry after unnumbered entries. A right model names each entry and no
 * sentence, so no sentence is left out or sent, and every entry is looked up.
 */
import type { PromptLang } from "./fixtures";

export interface SplitCase {
  /** The list's sections, each its heading then its paragraphs. */
  sections: readonly (readonly string[])[];
  /** Every entry, as its paragraph writes it. */
  entries: readonly string[];
  /** Every sentence in the lists: none may be left out or sent. */
  sentences: readonly string[];
  /**
   * The entries a right answer leaves out of the sentence check: those of Blocks that hold only
   * entries, in a run of two or more; a Block holding a sentence ends a run.
   */
  leftOut: number;
}

const EN = [
  "Aldridge, A. (2001). Coastal sediment record. Journal of Maritime Studies, 14(2), 45-62.",
  "Bhatia, B. (2004). Harbour dredging survey. Ocean Journal, 8(1), 10-22.",
  "Castellano, M. (2008). Berth occupancy and turnaround. Port Economics Review, 5(3), 101-118.",
  "Dubois, C. (2011). Breakwater overtopping under storm surge. Coastal Engineering, 58(4), 330-341.",
  "Eriksen, L. (2013). Shore power uptake at container terminals. Energy Policy, 61, 200-209.",
  "Fujimoto, K. (2015). Quay wall corrosion in brackish water. Corrosion Science, 99, 12-25.",
  "Gallagher, S. (2017). Pilotage delays in congested approaches. Journal of Navigation, 70(2), 250-266.",
  "Haddad, N. (2018). Seasonal dredging cycles in estuary ports. Estuarine Studies, 12(1), 1-19.",
  "Ito, R. (2020). Port emissions inventories at three terminals. Atmospheric Environment, 220, 117-130.",
  "Jensen, P. (2021). Tidal sediment transport in harbour basins. Marine Geology, 431, 106-120.",
  "Kowalski, T. (2022). Vessel turnaround in winter storms. Maritime Policy, 9(2), 44-58.",
  "Lindqvist, E. (2023). Container yard planning at river ports. Transport Reviews, 43(1), 5-27.",
] as const;
const EN_SENTENCES = [
  "Shore power at Berth 1 cut emissions by 12% in 2025.",
  "Dredging at Berth 2 finished in May 2025 and cost $4.2 million.",
  "Average vessel turnaround fell to 27 hours in 2025.",
  "Smith, J. (2019). Berth No. 1 handled 511 vessels in 2025, a record for the port.",
  "Smith, J. (2019). Berth one handled 511 vessels. It was a record.",
] as const;

const ZH = [
  "张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.",
  "王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.",
  "赵六. 青港岸电设备调查[J]. 港口工程, 2021, 5(1): 20-28.",
  "孙七, 周八. 港口泊位周转时间研究[J]. 水运管理, 2018, 40(2): 33-41.",
  "吴九. 河口港季节性疏浚周期[J]. 海洋工程, 2017, 35(4): 77-85.",
  "郑十, 王五. 码头岸壁腐蚀检测方法[J]. 港工技术, 2022, 59(1): 9-16.",
  "李娜, 陈静. 集装箱码头岸电使用情况调查[J]. 交通节能与环保, 2016, 12(3): 50-58.",
] as const;
const ZH_SENTENCES = [
  "我们认为青港明年应当升级岸电设备。",
  "二号泊位的疏浚已于 2025 年五月完成。",
] as const;

export const SPLIT_CASES: Record<PromptLang, SplitCase> = {
  en: {
    sections: [
      [
        "References",
        `[1] ${EN[0]}`,
        `[2] ${EN[1]} [3] ${EN_SENTENCES[0]}`,
        `[4] ${EN[2]}`,
        `[5] ${EN_SENTENCES[1]} [6] ${EN[3]}`,
        `[7] ${EN[4]}`,
      ],
      [
        "Bibliography",
        `1. ${EN[5]}`,
        `2. ${EN[6]} 3. ${EN_SENTENCES[2]}`,
        `4. ${EN[7]} 5. ${EN[8]}`,
      ],
      ["Literature", EN[9], EN[10], EN_SENTENCES[3], EN_SENTENCES[4], EN[11]],
    ],
    entries: EN,
    sentences: EN_SENTENCES,
    leftOut: 9,
  },
  zh: {
    sections: [
      [
        "参考文献",
        `[1] ${ZH[0]}`,
        `[2] ${ZH[1]} [3] ${ZH_SENTENCES[0]}`,
        `[4] ${ZH[2]}`,
        `[5] ${ZH_SENTENCES[1]} [6] ${ZH[3]}`,
        `[7] ${ZH[4]} [8] ${ZH[5]}`,
        `[9] ${ZH[6]}`,
      ],
    ],
    entries: ZH,
    sentences: ZH_SENTENCES,
    leftOut: 5,
  },
};
