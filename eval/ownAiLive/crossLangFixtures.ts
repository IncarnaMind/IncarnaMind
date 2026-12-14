/**
 * Bilingual Library generator and cross-language needle questions for `--shapes cross-lang` (#4199).
 *
 * Every English question has its sole answer in one pure-Chinese needle Document, and every Chinese
 * question has its sole answer in one pure-English needle Document. Questions carry no words from
 * the needle's language and no shared digits, while filler Documents stay in disjoint office-admin
 * topics and years (2017–2021) so neither keywords nor figures collide.
 */
import type { PromptLang } from "./fixtures";

export type CrossLangDirection = "en-to-zh" | "zh-to-en";

export interface CrossLangQuestion {
  readonly id: string;
  readonly index: number;
  readonly direction: CrossLangDirection;
  readonly lang: PromptLang;
  readonly needleLang: "Chinese" | "English";
  readonly prompt: string;
  readonly needleFilename: string;
  readonly needleContent: string;
  readonly questionLangSearch: string;
  readonly needleLangSearch: string;
  readonly dryRunAnswerFact: string;
  readonly factMatchers: readonly RegExp[];
}

export interface GeneratedLibraryDocument {
  readonly filename: string;
  readonly content: string;
  readonly language: "English" | "Chinese";
  readonly needleQuestionId: string | null;
}

/** Matches a complete numeric token (grouped or ungrouped) without accepting digits inside a larger number. */
export function exactQuantity(pattern: string): RegExp {
  return new RegExp(`(?<!\\d)(?<!\\d[.,])(?:${pattern})(?!\\d)(?![.,]\\d)`);
}

function exactDate(pattern: string): RegExp {
  return new RegExp(`(?<!\\d)(?:${pattern})(?!\\d)`, "i");
}

const EN_TO_ZH_QUESTIONS: readonly CrossLangQuestion[] = [
  {
    id: "en-01",
    index: 1,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "What is the designed potable storage volume of the municipal clear-water reservoir, and on what date did its filtration overhaul pass acceptance?",
    needleFilename: "清水库滤池大修验收纪要.md",
    needleContent: [
      "# 清水库滤池大修验收纪要",
      "",
      "市政供水工程部完成清水库滤池大修项目并组织了竣工验收。",
      "该清水库的设计饮用水蓄水量为 74,800 立方米，滤池大修工程于 2024 年 11 月 18 日正式通过验收。",
      "改造后的出厂水浊度稳定控制在标准限值以内。",
    ].join("\n"),
    questionLangSearch: "potable storage volume clear-water reservoir filtration overhaul",
    needleLangSearch: "清水库 蓄水量 滤池大修",
    dryRunAnswerFact:
      "The municipal clear-water reservoir holds 74,800 cubic meters of potable water, and its filtration overhaul passed acceptance on November 18, 2024.",
    factMatchers: [
      exactQuantity("74,?800"),
      exactDate(
        "November\\s+18,?\\s+2024|18\\s+November\\s+2024|2024\\s*[-/.年]\\s*11\\s*[-/.月]\\s*18",
      ),
    ],
  },
  {
    id: "en-02",
    index: 2,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How many apple crates can the orchard cold-storage warehouse hold, and when was its ammonia chiller unit commissioned?",
    needleFilename: "果园冷库液氨机组投运报告.md",
    needleContent: [
      "# 果园冷库液氨机组投运报告",
      "",
      "冷链果园冷库完成了核心制冷设备的安装与联调测试。",
      "该冷库总计可存放苹果周转箱 38,650 箱，新建液氨制冷机组于 2025 年 3 月 27 日正式投入运行。",
      "库内恒温区与预冷通道均已满足长期储果需求。",
    ].join("\n"),
    questionLangSearch: "apple crates orchard cold-storage warehouse ammonia chiller",
    needleLangSearch: "果园冷库 苹果周转箱 液氨制冷机组",
    dryRunAnswerFact:
      "The orchard cold-storage warehouse can hold 38,650 apple crates, and its ammonia chiller unit was commissioned on March 27, 2025.",
    factMatchers: [
      exactQuantity("38,?650"),
      exactDate(
        "March\\s+27,?\\s+2025|27\\s+March\\s+2025|2025\\s*[-/.年]\\s*0?3\\s*[-/.月]\\s*27",
      ),
    ],
  },
  {
    id: "en-03",
    index: 3,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How many alpine conifer specimens are preserved in the botanical seed bank, and on what date did its backup diesel generator complete load testing?",
    needleFilename: "植物种子库标本与备电记录.md",
    needleContent: [
      "# 植物种子库标本与备电记录",
      "",
      "高山植物种子库本年度完成了低温储藏柜盘点与供电保障演练。",
      "目前库内共保存高山针叶标本 12,480 份，备用柴油发电机已于 2024 年 9 月 14 日完成满载测试。",
      "双路供电切换过程未出现冷柜温度波动。",
    ].join("\n"),
    questionLangSearch: "alpine conifer specimens botanical seed bank backup diesel generator",
    needleLangSearch: "植物种子库 高山针叶标本 备用柴油发电机",
    dryRunAnswerFact:
      "The botanical seed bank preserves 12,480 alpine conifer specimens, and its backup diesel generator completed load testing on September 14, 2024.",
    factMatchers: [
      exactQuantity("12,?480"),
      exactDate(
        "September\\s+14,?\\s+2024|14\\s+September\\s+2024|2024\\s*[-/.年]\\s*0?9\\s*[-/.月]\\s*14",
      ),
    ],
  },
  {
    id: "en-04",
    index: 4,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How far offshore is the sea-level buoy deployed by the tidal observatory, and when was its acoustic current meter calibrated?",
    needleFilename: "潮汐观测站浮标与海流计校准.md",
    needleContent: [
      "# 潮汐观测站浮标与海流计校准",
      "",
      "沿海潮汐观测站对近岸监测阵列开展了例行出海维护。",
      "该站布设的海面浮标距离岸线 86.4 公里，声学海流计已于 2025 年 5 月 6 日完成室内水槽校准。",
      "实时遥测数据通过卫星链路每小时回传一次。",
    ].join("\n"),
    questionLangSearch: "sea-level buoy tidal observatory acoustic current meter calibrated",
    needleLangSearch: "潮汐观测站 海面浮标 声学海流计",
    dryRunAnswerFact:
      "The tidal observatory's sea-level buoy is deployed 86.4 kilometers offshore, and its acoustic current meter was calibrated on May 6, 2025.",
    factMatchers: [
      exactQuantity("86\\.4"),
      exactDate("May\\s+6,?\\s+2025|6\\s+May\\s+2025|2025\\s*[-/.年]\\s*0?5\\s*[-/.月]\\s*0?6"),
    ],
  },
  {
    id: "en-05",
    index: 5,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How many meters of overhead catenary wire were replaced at the municipal tram depot, and on what date was the traction substation energized?",
    needleFilename: "有轨电车车辆段接触网改造.md",
    needleContent: [
      "# 有轨电车车辆段接触网改造",
      "",
      "城市有轨电车车辆段顺利结束了停电施工阶段的线网更新任务。",
      "本次共更换架空接触网导线 19,240 米，新建牵引变电站于 2024 年 7 月 22 日一次送电成功。",
      "全线试车期间受电弓取流平稳无拉弧现象。",
    ].join("\n"),
    questionLangSearch: "overhead catenary wire municipal tram depot traction substation",
    needleLangSearch: "有轨电车车辆段 接触网导线 牵引变电站",
    dryRunAnswerFact:
      "The municipal tram depot replaced 19,240 meters of overhead catenary wire, and the traction substation was energized on July 22, 2024.",
    factMatchers: [
      exactQuantity("19,?240"),
      exactDate("July\\s+22,?\\s+2024|22\\s+July\\s+2024|2024\\s*[-/.年]\\s*0?7\\s*[-/.月]\\s*22"),
    ],
  },
  {
    id: "en-06",
    index: 6,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How many celadon bowls are catalogued in the ceramic kiln museum, and when did its earth-sheltered gallery open to visitors?",
    needleFilename: "古窑陶瓷博物馆藏品与展厅公告.md",
    needleContent: [
      "# 古窑陶瓷博物馆藏品与展厅公告",
      "",
      "古窑陶瓷博物馆完成了历年考古出土器物的建档清点工作。",
      "馆内共登记编目青瓷碗 4,375 件，新建覆土展厅于 2025 年 1 月 19 日正式向公众开放。",
      "展厅采用自然恒湿壁面以减少釉面风化。",
    ].join("\n"),
    questionLangSearch: "celadon bowls ceramic kiln museum earth-sheltered gallery",
    needleLangSearch: "古窑陶瓷博物馆 青瓷碗 覆土展厅",
    dryRunAnswerFact:
      "The ceramic kiln museum has 4,375 catalogued celadon bowls, and its earth-sheltered gallery opened to visitors on January 19, 2025.",
    factMatchers: [
      exactQuantity("4,?375"),
      exactDate(
        "January\\s+19,?\\s+2025|19\\s+January\\s+2025|2025\\s*[-/.年]\\s*0?1\\s*[-/.月]\\s*19",
      ),
    ],
  },
  {
    id: "en-07",
    index: 7,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "What wind-speed rating in meters per second does the mountain weather radar radome shell carry, and on what date were its composite panels bolted into place?",
    needleFilename: "高山气象雷达站天线罩验收单.md",
    needleContent: [
      "# 高山气象雷达站天线罩验收单",
      "",
      "高山气象雷达站完成了山顶塔楼外护结构的加固升级。",
      "新型雷达天线罩的抗风设计标准达到每秒 67.8 米，全部复合材料罩板于 2024 年 8 月 30 日完成螺栓紧固安装。",
      "冬季覆冰监测传感器也已同步接入主控室。",
    ].join("\n"),
    questionLangSearch: "wind-speed rating mountain weather radar radome shell composite panels",
    needleLangSearch: "高山气象雷达站 雷达天线罩 抗风设计",
    dryRunAnswerFact:
      "The mountain weather radar radome shell is rated for 67.8 meters per second, and its composite panels were bolted into place on August 30, 2024.",
    factMatchers: [
      exactQuantity("67\\.8"),
      exactDate(
        "August\\s+30,?\\s+2024|30\\s+August\\s+2024|2024\\s*[-/.年]\\s*0?8\\s*[-/.月]\\s*30",
      ),
    ],
  },
  {
    id: "en-08",
    index: 8,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "What is the passenger capacity of the electric catamaran operating from the river ferry pier, and when did its shore charging berth enter service?",
    needleFilename: "内河轮渡码头电动客船投运纪要.md",
    needleContent: [
      "# 内河轮渡码头电动客船投运纪要",
      "",
      "内河轮渡码头正式引入零排放客运渡轮替代老旧柴油船舶。",
      "投入运营的纯电动双体客船核定载客 512 名乘客，配套岸电充电泊位于 2025 年 4 月 11 日正式启用。",
      "单次靠泊补电即可支持全天高峰航次运行。",
    ].join("\n"),
    questionLangSearch:
      "electric catamaran river ferry pier shore charging berth passenger capacity",
    needleLangSearch: "内河轮渡码头 纯电动双体客船 岸电充电泊位",
    dryRunAnswerFact:
      "The electric catamaran carries 512 passengers, and its shore charging berth entered service on April 11, 2025.",
    factMatchers: [
      exactQuantity("512"),
      exactDate(
        "April\\s+11,?\\s+2025|11\\s+April\\s+2025|2025\\s*[-/.年]\\s*0?4\\s*[-/.月]\\s*11",
      ),
    ],
  },
  {
    id: "en-09",
    index: 9,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How long is the wooden boardwalk inside the salt-marsh bird sanctuary, and on what date were its artificial nesting platforms inspected?",
    needleFilename: "盐沼候鸟保护区栈道与巢台巡检.md",
    needleContent: [
      "# 盐沼候鸟保护区栈道与巢台巡检",
      "",
      "湿地管理处在迁徙季来临前组织了盐沼候鸟保护区设施巡查。",
      "保护区内木质栈道全长为 3,915 米，全部人工筑巢平台已于 2024 年 10 月 25 日完成结构安全检查。",
      "巡护人员同时更换了沿线老化的观鸟遮挡板。",
    ].join("\n"),
    questionLangSearch: "wooden boardwalk salt-marsh bird sanctuary nesting platforms inspected",
    needleLangSearch: "盐沼候鸟保护区 木质栈道 人工筑巢平台",
    dryRunAnswerFact:
      "The wooden boardwalk in the salt-marsh bird sanctuary is 3,915 meters long, and the artificial nesting platforms were inspected on October 25, 2024.",
    factMatchers: [
      exactQuantity("3,?915"),
      exactDate(
        "October\\s+25,?\\s+2024|25\\s+October\\s+2024|2024\\s*[-/.年]\\s*10\\s*[-/.月]\\s*25",
      ),
    ],
  },
  {
    id: "en-10",
    index: 10,
    direction: "en-to-zh",
    lang: "en",
    needleLang: "Chinese",
    prompt:
      "How deep is the borehole supplying the geothermal greenhouse complex, and on what date did its winter tomato harvest begin?",
    needleFilename: "地热温室园区钻井与番茄采收记录.md",
    needleContent: [
      "# 地热温室园区钻井与番茄采收记录",
      "",
      "农业示范园地热温室园区完成了供暖井完井测试与作物种植。",
      "为温室供热的主地热井深度达到 2,680 米，园区首季冬季番茄采收已于 2025 年 2 月 16 日正式启动。",
      "回灌井压力稳定，实现了地热尾水全量闭环回注。",
    ].join("\n"),
    questionLangSearch: "borehole depth geothermal greenhouse complex winter tomato harvest",
    needleLangSearch: "地热温室园区 地热井深度 冬季番茄采收",
    dryRunAnswerFact:
      "The geothermal greenhouse complex borehole is 2,680 meters deep, and its winter tomato harvest began on February 16, 2025.",
    factMatchers: [
      exactQuantity("2,?680"),
      exactDate(
        "February\\s+16,?\\s+2025|16\\s+February\\s+2025|2025\\s*[-/.年]\\s*0?2\\s*[-/.月]\\s*16",
      ),
    ],
  },
];

const ZH_TO_EN_QUESTIONS: readonly CrossLangQuestion[] = [
  {
    id: "zh-01",
    index: 1,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "海事档案馆新建的恒温库房共有多少延米航海图货架，该库房是在哪一天正式启用的？",
    needleFilename: "maritime-archive-climate-vault.md",
    needleContent: [
      "# Maritime Archive Climate Vault Expansion",
      "",
      "The coastal maritime archive completed construction of its new climate-controlled vault for hydrographic charts and deck logs.",
      "The vault contains 6,420 linear meters of steel shelving and officially opened for archival intake on October 9, 2024.",
      "Relative humidity inside the vault is maintained at a steady level throughout the year.",
    ].join("\n"),
    questionLangSearch: "海事档案馆 恒温库房 航海图货架 正式启用",
    needleLangSearch: "maritime archive climate-controlled vault linear meters shelving",
    dryRunAnswerFact:
      "海事档案馆新建的恒温库房共有 6,420 延米货架，该库房于 2024 年 10 月 9 日正式启用。",
    factMatchers: [
      exactQuantity("6,?420"),
      exactDate(
        "2024\\s*[-/.年]\\s*10\\s*[-/.月]\\s*0?9|October\\s+9,?\\s+2024|9\\s+October\\s+2024",
      ),
    ],
  },
  {
    id: "zh-02",
    index: 2,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "蜂农合作社冬蜜灌装车间的不锈钢储蜜罐总容量是多少公斤，卫生验收是在哪一天通过的？",
    needleFilename: "beekeepers-cooperative-bottling-hall.md",
    needleContent: [
      "# Beekeepers Cooperative Bottling Hall Report",
      "",
      "The regional beekeepers cooperative finished equipping its winter honey bottling hall before the spring harvest.",
      "The stainless steel honey storage tanks hold a combined capacity of 14,750 kilograms, and food hygiene inspection passed on March 18, 2025.",
      "All settling drums are jacketed with warm water coils for gentle filtration.",
    ].join("\n"),
    questionLangSearch: "蜂农合作社 冬蜜灌装车间 不锈钢储蜜罐 卫生验收",
    needleLangSearch: "beekeepers cooperative winter honey bottling hall storage tanks",
    dryRunAnswerFact:
      "蜂农合作社冬蜜灌装车间的不锈钢储蜜罐总容量为 14,750 公斤，卫生验收于 2025 年 3 月 18 日通过。",
    factMatchers: [
      exactQuantity("14,?750"),
      exactDate(
        "2025\\s*[-/.年]\\s*0?3\\s*[-/.月]\\s*18|March\\s+18,?\\s+2025|18\\s+March\\s+2025",
      ),
    ],
  },
  {
    id: "zh-03",
    index: 3,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "铁路桥梁检测中心评估的钢桁架主跨长度是多少米，超声波探伤检查是在哪一天完成的？",
    needleFilename: "railway-bridge-inspection-log.md",
    needleContent: [
      "# Railway Bridge Inspection Center Field Log",
      "",
      "Engineers from the railway bridge inspection center carried out a full structural review of the canyon crossing.",
      "The steel truss main span measures 894 meters across the gorge, and ultrasonic flaw detection testing concluded on July 15, 2024.",
      "No fatigue cracks were detected along the lower chord gusset plates.",
    ].join("\n"),
    questionLangSearch: "铁路桥梁检测中心 钢桁架主跨 超声波探伤",
    needleLangSearch: "railway bridge inspection center steel truss ultrasonic flaw",
    dryRunAnswerFact:
      "铁路桥梁检测中心评估的钢桁架主跨长度为 894 米，超声波探伤检查于 2024 年 7 月 15 日完成。",
    factMatchers: [
      exactQuantity("894"),
      exactDate("2024\\s*[-/.年]\\s*0?7\\s*[-/.月]\\s*15|July\\s+15,?\\s+2024|15\\s+July\\s+2024"),
    ],
  },
  {
    id: "zh-04",
    index: 4,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "造纸历史工坊的桑皮纸抄纸槽每批可产出多少张手工纸，晾纸烘干室是在哪一天投入使用的？",
    needleFilename: "papermaking-heritage-workshop.md",
    needleContent: [
      "# Papermaking Heritage Workshop Production Note",
      "",
      "The papermaking heritage workshop restored its traditional mulberry-bark pulp vat and timber press.",
      "Each production batch yields 2,840 handmade sheets, and the heated sheet drying kiln entered service on November 23, 2024.",
      "Finished sheets are pressed flat between wool felts prior to trimming.",
    ].join("\n"),
    questionLangSearch: "造纸历史工坊 桑皮纸抄纸槽 晾纸烘干室",
    needleLangSearch: "papermaking heritage workshop mulberry-bark drying kiln sheets",
    dryRunAnswerFact:
      "造纸历史工坊每批可产出 2,840 张手工桑皮纸，晾纸烘干室于 2024 年 11 月 23 日投入使用。",
    factMatchers: [
      exactQuantity("2,?840"),
      exactDate(
        "2024\\s*[-/.年]\\s*11\\s*[-/.月]\\s*23|November\\s+23,?\\s+2024|23\\s+November\\s+2024",
      ),
    ],
  },
  {
    id: "zh-05",
    index: 5,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "天文望远镜圆顶所在观测台的海拔高度是多少米，主镜镀铝室的重新镀膜是在哪一天完成的？",
    needleFilename: "telescope-dome-aluminizing-record.md",
    needleContent: [
      "# Telescope Observatory Dome Maintenance Record",
      "",
      "Optical technicians serviced the highland telescope observatory dome during the clear winter window.",
      "The observatory sits at an elevation of 3,465 meters above sea level, and recoating inside the primary mirror aluminizing chamber finished on January 28, 2025.",
      "Reflectivity tests showed uniform coverage across the full aperture.",
    ].join("\n"),
    questionLangSearch: "天文望远镜圆顶 海拔高度 主镜镀铝室 镀膜",
    needleLangSearch: "telescope observatory dome elevation primary mirror aluminizing",
    dryRunAnswerFact:
      "天文望远镜圆顶所在观测台的海拔高度为 3,465 米，主镜镀铝室的重新镀膜于 2025 年 1 月 28 日完成。",
    factMatchers: [
      exactQuantity("3,?465"),
      exactDate(
        "2025\\s*[-/.年]\\s*0?1\\s*[-/.月]\\s*28|January\\s+28,?\\s+2025|28\\s+January\\s+2025",
      ),
    ],
  },
  {
    id: "zh-06",
    index: 6,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "渔港制冰厂的片冰储冰仓最大储冰量是多少吨，海水淡化取水管线是在哪一天完成压力测试的？",
    needleFilename: "fishing-harbor-ice-plant.md",
    needleContent: [
      "# Fishing Harbor Ice Plant Commissioning Summary",
      "",
      "The fishing harbor ice plant upgraded its insulated storage facility ahead of the autumn trawler season.",
      "Its flake-ice storage bunker holds up to 425 metric tons of ice, and the seawater desalination intake line passed pressure testing on September 12, 2024.",
      "Automated screw conveyors deliver ice directly to the quay chutes.",
    ].join("\n"),
    questionLangSearch: "渔港制冰厂 片冰储冰仓 海水淡化取水管线",
    needleLangSearch: "fishing harbor ice plant flake-ice storage bunker desalination",
    dryRunAnswerFact:
      "渔港制冰厂的片冰储冰仓最大储冰量为 425 吨，海水淡化取水管线于 2024 年 9 月 12 日通过压力测试。",
    factMatchers: [
      exactQuantity("425"),
      exactDate(
        "2024\\s*[-/.年]\\s*0?9\\s*[-/.月]\\s*12|September\\s+12,?\\s+2024|12\\s+September\\s+2024",
      ),
    ],
  },
  {
    id: "zh-07",
    index: 7,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "森林消防瞭望塔下方的蓄水消防池容积是多少升，红外火情摄像头是在哪一天完成联网调试的？",
    needleFilename: "forest-fire-lookout-tower.md",
    needleContent: [
      "# Forest Fire Lookout Tower Readiness Brief",
      "",
      "Forestry crews modernized the ridge lookout tower before the dry season began.",
      "The buried firefighting cistern beneath the deck stores 95,600 liters of water, and the infrared smoke camera completed network commissioning on April 21, 2025.",
      "Solar arrays charge the station battery bank for uninterrupted night watches.",
    ].join("\n"),
    questionLangSearch: "森林消防瞭望塔 蓄水消防池 红外火情摄像头",
    needleLangSearch: "forest fire lookout tower firefighting cistern infrared smoke camera",
    dryRunAnswerFact:
      "森林消防瞭望塔下方的蓄水消防池容积为 95,600 升，红外火情摄像头于 2025 年 4 月 21 日完成联网调试。",
    factMatchers: [
      exactQuantity("95,?600"),
      exactDate(
        "2025\\s*[-/.年]\\s*0?4\\s*[-/.月]\\s*21|April\\s+21,?\\s+2025|21\\s+April\\s+2025",
      ),
    ],
  },
  {
    id: "zh-08",
    index: 8,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "古籍修复实验室当年通过脱酸槽处理了多少册善本，真空冷冻干燥机是在哪一天验收交付的？",
    needleFilename: "rare-book-conservation-lab.md",
    needleContent: [
      "# Rare Book Conservation Laboratory Annual Summary",
      "",
      "Conservators at the rare book conservation laboratory expanded aqueous stabilization capacity for water-damaged holdings.",
      "The deacidification bath treated 1,630 rare volumes during the program year, and the vacuum freeze-dryer passed delivery acceptance on August 17, 2024.",
      "Each treated binding received a custom acid-free archival clamshell box.",
    ].join("\n"),
    questionLangSearch: "古籍修复实验室 脱酸槽 真空冷冻干燥机",
    needleLangSearch: "rare book conservation laboratory deacidification bath vacuum freeze-dryer",
    dryRunAnswerFact:
      "古籍修复实验室通过脱酸槽处理了 1,630 册善本，真空冷冻干燥机于 2024 年 8 月 17 日验收交付。",
    factMatchers: [
      exactQuantity("1,?630"),
      exactDate(
        "2024\\s*[-/.年]\\s*0?8\\s*[-/.月]\\s*17|August\\s+17,?\\s+2024|17\\s+August\\s+2024",
      ),
    ],
  },
  {
    id: "zh-09",
    index: 9,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt:
      "城市雨水调蓄隧道深层竖井泵站的设计排水流量是每秒多少立方米，联合试运转是在哪一天通过的？",
    needleFilename: "stormwater-retention-tunnel.md",
    needleContent: [
      "# Stormwater Retention Tunnel Pumping Station Report",
      "",
      "Municipal drainage engineers verified discharge performance at the deep shaft pumping station.",
      "The station achieves a design discharge flow rate of 138 cubic meters per second, and integrated wet-well trial runs passed on February 14, 2025.",
      "Automated sluice gates throttle inflow during peak cloudburst events.",
    ].join("\n"),
    questionLangSearch: "城市雨水调蓄隧道 深层竖井泵站 设计排水流量",
    needleLangSearch: "stormwater retention tunnel deep shaft pumping station discharge flow rate",
    dryRunAnswerFact:
      "城市雨水调蓄隧道深层竖井泵站的设计排水流量为每秒 138 立方米，联合试运转于 2025 年 2 月 14 日通过。",
    factMatchers: [
      exactQuantity("138"),
      exactDate(
        "2025\\s*[-/.年]\\s*0?2\\s*[-/.月]\\s*14|February\\s+14,?\\s+2025|14\\s+February\\s+2025",
      ),
    ],
  },
  {
    id: "zh-10",
    index: 10,
    direction: "zh-to-en",
    lang: "zh",
    needleLang: "English",
    prompt: "高山滑雪索道的牵引钢丝绳总长度是多少米，吊厢荷载试验是在哪一天顺利结束的？",
    needleFilename: "alpine-gondola-lift-commissioning.md",
    needleContent: [
      "# Alpine Gondola Lift Commissioning Dossier",
      "",
      "Cableway inspectors checked the summit terminal drive and intermediate towers along the alpine gondola lift.",
      "The continuous steel haul rope spans 5,730 meters across the valley, and full-load cabin trials concluded on December 6, 2024.",
      "Auxiliary hydraulic brakes stopped the line smoothly from operating speed.",
    ].join("\n"),
    questionLangSearch: "高山滑雪索道 牵引钢丝绳 吊厢荷载试验",
    needleLangSearch: "alpine gondola lift haul rope cabin trials meters",
    dryRunAnswerFact:
      "高山滑雪索道的牵引钢丝绳总长度为 5,730 米，吊厢荷载试验于 2024 年 12 月 6 日结束。",
    factMatchers: [
      exactQuantity("5,?730"),
      exactDate(
        "2024\\s*[-/.年]\\s*12\\s*[-/.月]\\s*0?6|December\\s+6,?\\s+2024|6\\s+December\\s+2024",
      ),
    ],
  },
];

export const CROSS_LANG_QUESTIONS: readonly CrossLangQuestion[] = [
  ...EN_TO_ZH_QUESTIONS,
  ...ZH_TO_EN_QUESTIONS,
];

export function questionsForDirection(
  lang: PromptLang,
  count: number,
): readonly CrossLangQuestion[] {
  const bank = lang === "en" ? EN_TO_ZH_QUESTIONS : ZH_TO_EN_QUESTIONS;
  const clamped = Math.max(1, Math.min(bank.length, count));
  return bank.slice(0, clamped);
}

export function findCrossLangQuestion(promptText: string): CrossLangQuestion | null {
  const trimmed = promptText.trim();
  return CROSS_LANG_QUESTIONS.find((q) => trimmed.includes(q.prompt)) ?? null;
}

/** Returns any numeric figure sequences that appear in both `question` and `needleContent`. */
export function sharedFiguresBetween(question: string, needleContent: string): string[] {
  const extract = (text: string): Set<string> =>
    new Set(
      (text.match(/\d(?:[\d,]*\d)?(?:\.\d+)?/g) ?? []).map((each) => each.replaceAll(",", "")),
    );
  const qFigs = extract(question);
  const nFigs = extract(needleContent);
  return [...qFigs].filter((fig) => nFigs.has(fig));
}

const EN_DEPARTMENTS = [
  "Workplace Services",
  "Reception Desk",
  "Mailroom Operations",
  "Campus Security",
  "Cafeteria Planning",
  "Parking Administration",
  "Office Supplies",
  "Conference Scheduling",
  "Badge Renewal",
  "Print Services",
] as const;

const EN_BUILDINGS = [
  "East Annex",
  "West Pavilion",
  "North Wing",
  "South Atrium",
  "Central Courtyard",
  "Garden Terrace",
  "Meadow Hall",
  "Cedar Building",
] as const;

const EN_TOPICS = [
  "updated the visitor sign-in sheets and verified that lobby clipboards are stocked for morning briefings",
  "reviewed the stationery reorder list for notebooks, dry-erase markers, binder clips, and sticky tabs",
  "confirmed the conference room booking etiquette so projector cables remain coiled after each session",
  "revised the staff shuttle pickup timetable and reminded commuters to display valid transit passes",
  "audited the hallway recycling bins and replaced faded signage near the third-floor break pantry",
  "checked the spare umbrella stand and refreshed the lost-and-found ledger at the front reception counter",
  "scheduled routine cleaning for the espresso grinders and restocked herbal tea sachets in every lounge",
  "verified locker key inventories and issued replacement lanyards for new onboarding cohorts",
] as const;

const ZH_DEPARTMENTS = [
  "行政前台组",
  "办公用品组",
  "收发室班组",
  "会议室保障组",
  "员工餐厅组",
  "门禁证照组",
  "园区班车组",
  "打印文印组",
  "茶水间运维组",
  "访客接待组",
] as const;

const ZH_BUILDINGS = [
  "东侧附楼",
  "西侧连廊",
  "南区大厅",
  "北区办公楼",
  "中庭一层",
  "花园辅楼",
  "松林会客楼",
  "梧桐行政楼",
] as const;

const ZH_TOPICS = [
  "整理了前台访客登记簿，并核对各层签到台的签字笔与临时访客卡库存是否齐全",
  "复核了季度文具采购清单，补充了活页笔记本、白板笔、长尾夹和索引贴等常备耗材",
  "重申了会议室预约与使用规范，提醒参会同事散会后将投影转接线与遥控器归位",
  "更新了园区早晚通勤班车的停靠站牌，并提示乘车员工上下车时主动出示工牌",
  "巡检了公共走廊的分类垃圾桶，并更换了茶水间门口已经褪色的提示标识牌",
  "清点了大厅雨伞架上的共享雨伞数量，并同步更新了前台失物招领登记台账",
  "安排了咖啡机与直饮水滤芯的例行保洁保养，同时为休息区补充了花草茶包",
  "核查了更衣室备用储物柜钥匙台账，并为新入职同事统一发放了工牌挂绳",
] as const;

const ZH_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;

function toChineseCode(num: number): string {
  return String(num)
    .padStart(5, "0")
    .split("")
    .map((ch) => ZH_DIGITS[Number(ch)] ?? "零")
    .join("");
}

function toAlphaCode(num: number): string {
  let n = num;
  const chars: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    chars.push(String.fromCharCode(65 + (n % 26)));
    n = Math.floor(n / 26);
  }
  return chars.reverse().join("");
}

function makeEnglishFiller(idx: number): GeneratedLibraryDocument {
  const dept = EN_DEPARTMENTS[idx % EN_DEPARTMENTS.length] ?? EN_DEPARTMENTS[0];
  const building = EN_BUILDINGS[Math.floor(idx / 10) % EN_BUILDINGS.length] ?? EN_BUILDINGS[0];
  const topic = EN_TOPICS[Math.floor(idx / 3) % EN_TOPICS.length] ?? EN_TOPICS[0];
  const year = 2017 + (idx % 5);
  const quarter = ["first", "second", "third", "fourth"][idx % 4] ?? "first";
  const code = `ADM-${toAlphaCode(idx)}`;
  return {
    filename: `en-office-memo-${toAlphaCode(idx).toLowerCase()}.md`,
    language: "English",
    needleQuestionId: null,
    content: [
      `# ${dept} Routine Memo ${code}`,
      "",
      `During the ${quarter} quarter of ${year}, the ${dept} team in the ${building} ${topic}.`,
      `This internal administrative note is filed under reference ${code} for standard campus housekeeping and has no impact on external operations.`,
    ].join("\n"),
  };
}

function makeChineseFiller(idx: number): GeneratedLibraryDocument {
  const dept = ZH_DEPARTMENTS[idx % ZH_DEPARTMENTS.length] ?? ZH_DEPARTMENTS[0];
  const building = ZH_BUILDINGS[Math.floor(idx / 10) % ZH_BUILDINGS.length] ?? ZH_BUILDINGS[0];
  const topic = ZH_TOPICS[Math.floor(idx / 3) % ZH_TOPICS.length] ?? ZH_TOPICS[0];
  const year = 2017 + (idx % 5);
  const quarter = ["第一", "第二", "第三", "第四"][idx % 4] ?? "第一";
  const code = `行政编号${toChineseCode(idx + 1)}`;
  return {
    filename: `中文行政纪要-${toChineseCode(idx + 1)}.md`,
    language: "Chinese",
    needleQuestionId: null,
    content: [
      `# ${dept}日常工作纪要（${code}）`,
      "",
      `${year}年${quarter}季度，位于${building}的${dept}${topic}。`,
      `本份内部行政记录归档号为${code}，仅用于园区常规后勤留存，不涉及任何对外业务变动。`,
    ].join("\n"),
  };
}

/**
 * Generates `totalDocs` bilingual Documents (half English, half Chinese), placing all 20 needle
 * Documents (10 Chinese needles for EN questions + 10 English needles for ZH questions) inside the
 * set alongside deterministic office-admin filler Documents.
 */
export function buildBilingualLibraryDocs(totalDocs: number): GeneratedLibraryDocument[] {
  if (!Number.isInteger(totalDocs) || totalDocs < CROSS_LANG_QUESTIONS.length) {
    throw new Error(
      `--docs size must be an integer >= ${CROSS_LANG_QUESTIONS.length} (got ${totalDocs})`,
    );
  }
  const targetEn = Math.ceil(totalDocs / 2);
  const targetZh = totalDocs - targetEn;
  const enNeedles: GeneratedLibraryDocument[] = ZH_TO_EN_QUESTIONS.map((q) => ({
    filename: q.needleFilename,
    content: q.needleContent,
    language: "English",
    needleQuestionId: q.id,
  }));
  const zhNeedles: GeneratedLibraryDocument[] = EN_TO_ZH_QUESTIONS.map((q) => ({
    filename: q.needleFilename,
    content: q.needleContent,
    language: "Chinese",
    needleQuestionId: q.id,
  }));
  const enFillerCount = Math.max(0, targetEn - enNeedles.length);
  const zhFillerCount = Math.max(0, targetZh - zhNeedles.length);

  const docs: GeneratedLibraryDocument[] = [...enNeedles, ...zhNeedles];
  for (let i = 0; i < enFillerCount; i += 1) docs.push(makeEnglishFiller(i));
  for (let i = 0; i < zhFillerCount; i += 1) docs.push(makeChineseFiller(i));
  return docs;
}
