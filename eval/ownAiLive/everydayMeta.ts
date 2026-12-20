/**
 * Lightweight metadata for the `everyday` live-profile set (#4392): natural human requests,
 * planted facts, and the 6-paragraph edit Note in English and Simplified Chinese.
 *
 * Kept separate from PDF/Office binary builders so `dryRunFake.mjs` can import it quickly when
 * loading registered shape handlers without generating a 300-page PDF on startup.
 */
import type { PromptLang } from "./fixtures";

export type EverydayRequestKind = "question" | "summary" | "edit";

export interface EverydayPlantedFact {
  readonly id: string;
  readonly figure: string;
  readonly sentence: string;
  readonly page?: number;
  readonly documentFilename: string;
}

export interface EverydayFolderDocSpec {
  readonly filename: string;
  readonly kind: "markdown" | "docx" | "pdf" | "xlsx";
  readonly pages: number;
  readonly topicIndex: number;
  readonly fact: EverydayPlantedFact;
}

export const EVERYDAY_LARGE_PDF_PAGE_COUNT = 300;
export const EVERYDAY_TARGET_PDF_FACT_INDEX = 4; // Page 187

export const EVERYDAY_LARGE_PDF_FILENAME: Record<PromptLang, string> = {
  en: "Municipal-Operations-Review-2026.pdf",
  zh: "2026年市政运营年度报告.pdf",
};

export const EVERYDAY_LARGE_PDF_FOLDER_NAME: Record<PromptLang, string> = {
  en: "Municipal Operations Review",
  zh: "市政运营年度报告",
};

export const EVERYDAY_FOLDER_NAME: Record<PromptLang, string> = {
  en: "Meridian Regional Operations Dossier",
  zh: "子午线区域运营档案",
};

export const EVERYDAY_EDIT_FOLDER_NAME: Record<PromptLang, string> = {
  en: "Quarterly Briefings",
  zh: "季度简报",
};

export const EVERYDAY_EDIT_NOTE_TITLE: Record<PromptLang, string> = {
  en: "Quarterly Operations Brief",
  zh: "季度运营简报",
};

export const EVERYDAY_EDIT_STANDALONE_FILENAME: Record<PromptLang, string> = {
  en: "Quarterly-Brief.md",
  zh: "季度简报.md",
};

export const EVERYDAY_REQUEST_PROMPTS: Record<PromptLang, Record<EverydayRequestKind, string>> = {
  en: {
    question:
      "What rated peak output was approved for the Halcyon Substation transformer upgrade, and what page does it say so on?",
    summary: "Summarise this folder.",
    edit: "Make the third paragraph shorter. Keep its numbers.",
  },
  zh: {
    question: "海星变电站变压器改造获批的额定峰值出力是多少？在哪一页写的？",
    summary: "总结一下这个文件夹。",
    edit: "把第三段写短一些，保留里面的数字。",
  },
};

export const EVERYDAY_PDF_FACTS: Record<PromptLang, readonly EverydayPlantedFact[]> = {
  en: [
    {
      id: "pdf-1",
      page: 27,
      figure: "14.73",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "The Fenwick Weir spillway reinforcement budget was approved at $14.73 million for the upcoming works cycle.",
    },
    {
      id: "pdf-2",
      page: 64,
      figure: "4,812",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Track resurfacing along the Kestrel River light-rail corridor covered 4,812 meters of ballasted viaduct.",
    },
    {
      id: "pdf-3",
      page: 108,
      figure: "93.6%",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Pump reliability across the North Basin stormwater stations averaged 93.6% during the autumn storm trials.",
    },
    {
      id: "pdf-4",
      page: 149,
      figure: "1,648",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "The Ashbrook material recovery facility diverted 1,648 tonnes of glass cullet away from regional landfills.",
    },
    {
      id: "pdf-5",
      page: 187,
      figure: "38.45",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Following thermal load testing in October, the engineering board approved a rated peak output of 38.45 MW for the Halcyon Substation transformer upgrade.",
    },
    {
      id: "pdf-6",
      page: 223,
      figure: "7,294",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Phase two of the Cedar Valley district heating expansion connected 7,294 households to the central heat-exchange loop.",
    },
    {
      id: "pdf-7",
      page: 258,
      figure: "216.5",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Acoustic leak telemetry was extended across 216.5 km of trunk water mains in the western ridge zone.",
    },
    {
      id: "pdf-8",
      page: 289,
      figure: "6.84",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.en,
      sentence:
        "Emergency reserve drawdowns for coastal seawall grouting totaled $6.84 million across the eastern district.",
    },
  ],
  zh: [
    {
      id: "pdf-1",
      page: 27,
      figure: "14.73",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "芬威克堰溢洪道加固项目的核定预算为 14.73 亿元，纳入下一阶段施工周期。",
    },
    {
      id: "pdf-2",
      page: 64,
      figure: "4,812",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "红隼河轻轨走廊的轨道翻新工程共覆盖 4,812 米碎石道床高架段。",
    },
    {
      id: "pdf-3",
      page: 108,
      figure: "93.6%",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "北盆地雨水泵站在秋季暴雨测试期间的平均机组可靠率达到 93.6%。",
    },
    {
      id: "pdf-4",
      page: 149,
      figure: "1,648",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "阿什布鲁克资源回收中心共分流 1,648 吨碎玻璃原料，避免进入区域填埋场。",
    },
    {
      id: "pdf-5",
      page: 187,
      figure: "38.45",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence:
        "十月热负荷测试完成后，工程评审委员会核定海星变电站变压器改造的额定峰值出力为 38.45 兆瓦。",
    },
    {
      id: "pdf-6",
      page: 223,
      figure: "7,294",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "雪松谷区域供热二期扩建工程已将 7,294 户居民接入中央换热主环网。",
    },
    {
      id: "pdf-7",
      page: 258,
      figure: "216.5",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "西部山脊片区共有 216.5 公里供水主干管网完成了声学漏损遥测布设。",
    },
    {
      id: "pdf-8",
      page: 289,
      figure: "6.84",
      documentFilename: EVERYDAY_LARGE_PDF_FILENAME.zh,
      sentence: "东部海岸海堤灌浆加固累计动用应急储备资金 6.84 亿元。",
    },
  ],
};

export const EVERYDAY_FOLDER_DOC_SPECS: Record<PromptLang, readonly EverydayFolderDocSpec[]> = {
  en: [
    {
      filename: "01-Freight-Overview.md",
      kind: "markdown",
      pages: 3,
      topicIndex: 0,
      fact: {
        id: "folder-1",
        figure: "62.45",
        documentFilename: "01-Freight-Overview.md",
        sentence:
          "Regional freight billings for the Meridian corridor closed at $62.45 million across all contract tiers.",
      },
    },
    {
      filename: "02-Cold-Chain-Audit.pdf",
      kind: "pdf",
      pages: 8,
      topicIndex: 1,
      fact: {
        id: "folder-2",
        figure: "98.42%",
        page: 5,
        documentFilename: "02-Cold-Chain-Audit.pdf",
        sentence:
          "Independent sensor audits confirmed 98.42% thermal compliance across chilled pharmaceutical consignments.",
      },
    },
    {
      filename: "03-Fleet-Electrification-Plan.docx",
      kind: "docx",
      pages: 6,
      topicIndex: 2,
      fact: {
        id: "folder-3",
        figure: "347",
        documentFilename: "03-Fleet-Electrification-Plan.docx",
        sentence:
          "Depot procurement schedules commit to deploying 347 battery-electric delivery vans by the end of the rollout.",
      },
    },
    {
      filename: "04-Port-Tariff-Schedule.xlsx",
      kind: "xlsx",
      pages: 3,
      topicIndex: 3,
      fact: {
        id: "folder-4",
        figure: "284.75",
        documentFilename: "04-Port-Tariff-Schedule.xlsx",
        sentence:
          "The Meridian Quay special reefer gate tariff is set at $284.75 per handled container.",
      },
    },
    {
      filename: "05-Warehouse-Safety-Review.pdf",
      kind: "pdf",
      pages: 14,
      topicIndex: 4,
      fact: {
        id: "folder-5",
        figure: "1,264",
        page: 9,
        documentFilename: "05-Warehouse-Safety-Review.pdf",
        sentence:
          "Site safety officers closed 1,264 pallet-rack structural inspections with zero unresolved critical findings.",
      },
    },
    {
      filename: "06-Customs-Brokerage-Brief.md",
      kind: "markdown",
      pages: 5,
      topicIndex: 5,
      fact: {
        id: "folder-6",
        figure: "4.35",
        documentFilename: "06-Customs-Brokerage-Brief.md",
        sentence:
          "Median customs release time for pre-cleared bonded parcels fell to 4.35 hours after electronic manifesting.",
      },
    },
    {
      filename: "07-Supplier-Contract-Summary.docx",
      kind: "docx",
      pages: 11,
      topicIndex: 6,
      fact: {
        id: "folder-7",
        figure: "19.75%",
        documentFilename: "07-Supplier-Contract-Summary.docx",
        sentence:
          "Master carrier agreements trigger a 19.75% volume rebate once annual linehaul tenders pass the tier ceiling.",
      },
    },
    {
      filename: "08-Depot-Energy-Ledger.xlsx",
      kind: "xlsx",
      pages: 6,
      topicIndex: 7,
      fact: {
        id: "folder-8",
        figure: "6,428",
        documentFilename: "08-Depot-Energy-Ledger.xlsx",
        sentence: "Annual rooftop solar generation across all regional depots reached 6,428 MWh.",
      },
    },
    {
      filename: "09-Rail-Intermodal-Study.pdf",
      kind: "pdf",
      pages: 20,
      topicIndex: 8,
      fact: {
        id: "folder-9",
        figure: "73.8%",
        page: 13,
        documentFilename: "09-Rail-Intermodal-Study.pdf",
        sentence:
          "Double-stack rail intermodal departures reached 73.8% average container slot utilization across the inland loop.",
      },
    },
    {
      filename: "10-Staff-Training-Report.docx",
      kind: "docx",
      pages: 4,
      topicIndex: 9,
      fact: {
        id: "folder-10",
        figure: "892",
        documentFilename: "10-Staff-Training-Report.docx",
        sentence:
          "Annual hazardous-materials certification records list 892 active licensed operators across all regional depots.",
      },
    },
    {
      filename: "11-Claims-Loss-Register.md",
      kind: "markdown",
      pages: 2,
      topicIndex: 10,
      fact: {
        id: "folder-11",
        figure: "0.37%",
        documentFilename: "11-Claims-Loss-Register.md",
        sentence:
          "Settled cargo damage and shortage claims represented 0.37% of gross insured shipment value.",
      },
    },
    {
      filename: "12-Winter-Contingency-Playbook.md",
      kind: "markdown",
      pages: 7,
      topicIndex: 11,
      fact: {
        id: "folder-12",
        figure: "542",
        documentFilename: "12-Winter-Contingency-Playbook.md",
        sentence:
          "Northern staging yards hold 542 tonnes of liquid de-icing reserve ready for sub-zero corridor disruptions.",
      },
    },
  ],
  zh: [
    {
      filename: "01-货运概况.md",
      kind: "markdown",
      pages: 3,
      topicIndex: 0,
      fact: {
        id: "folder-1",
        figure: "62.45",
        documentFilename: "01-货运概况.md",
        sentence: "子午线走廊各合同层级的区域货运结算收入合计为 62.45 亿元。",
      },
    },
    {
      filename: "02-冷链审计报告.pdf",
      kind: "pdf",
      pages: 8,
      topicIndex: 1,
      fact: {
        id: "folder-2",
        figure: "98.42%",
        page: 5,
        documentFilename: "02-冷链审计报告.pdf",
        sentence: "独立温控传感器审计确认冷藏医药货物的温区合规率达到 98.42%。",
      },
    },
    {
      filename: "03-车队电动化方案.docx",
      kind: "docx",
      pages: 6,
      topicIndex: 2,
      fact: {
        id: "folder-3",
        figure: "347",
        documentFilename: "03-车队电动化方案.docx",
        sentence: "场站采购计划明确在项目收官前投运 347 辆纯电动配送厢车。",
      },
    },
    {
      filename: "04-港口费率表.xlsx",
      kind: "xlsx",
      pages: 3,
      topicIndex: 3,
      fact: {
        id: "folder-4",
        figure: "284.75",
        documentFilename: "04-港口费率表.xlsx",
        sentence: "子午线码头冷藏箱专闸装卸费率为每箱 284.75 元。",
      },
    },
    {
      filename: "05-仓储安全复核.pdf",
      kind: "pdf",
      pages: 14,
      topicIndex: 4,
      fact: {
        id: "folder-5",
        figure: "1,264",
        page: 9,
        documentFilename: "05-仓储安全复核.pdf",
        sentence: "现场安全专员累计完成 1,264 次货架结构安全巡检，未留存重大隐患。",
      },
    },
    {
      filename: "06-报关代理简报.md",
      kind: "markdown",
      pages: 5,
      topicIndex: 5,
      fact: {
        id: "folder-6",
        figure: "4.35",
        documentFilename: "06-报关代理简报.md",
        sentence: "启用电子舱单后，预申报保税包裹的报关放行中位耗时降至 4.35 小时。",
      },
    },
    {
      filename: "07-供应商合同摘要.docx",
      kind: "docx",
      pages: 11,
      topicIndex: 6,
      fact: {
        id: "folder-7",
        figure: "19.75%",
        documentFilename: "07-供应商合同摘要.docx",
        sentence: "主承运商框架协议规定年度干线运量达标后触发 19.75% 的阶梯返利。",
      },
    },
    {
      filename: "08-场站能耗台账.xlsx",
      kind: "xlsx",
      pages: 6,
      topicIndex: 7,
      fact: {
        id: "folder-8",
        figure: "6,428",
        documentFilename: "08-场站能耗台账.xlsx",
        sentence: "各区域场站屋顶光伏年发电总量达到 6,428 兆瓦时。",
      },
    },
    {
      filename: "09-铁水联运调研.pdf",
      kind: "pdf",
      pages: 20,
      topicIndex: 8,
      fact: {
        id: "folder-9",
        figure: "73.8%",
        page: 13,
        documentFilename: "09-铁水联运调研.pdf",
        sentence: "内陆环线双层集装箱铁水联运班列的平均舱位利用率达到 73.8%。",
      },
    },
    {
      filename: "10-员工培训报告.docx",
      kind: "docx",
      pages: 4,
      topicIndex: 9,
      fact: {
        id: "folder-10",
        figure: "892",
        documentFilename: "10-员工培训报告.docx",
        sentence: "年度危化品作业资质台账显示各区域场站共有 892 名持证在岗操作员。",
      },
    },
    {
      filename: "11-理赔与货损记录.md",
      kind: "markdown",
      pages: 2,
      topicIndex: 10,
      fact: {
        id: "folder-11",
        figure: "0.37%",
        documentFilename: "11-理赔与货损记录.md",
        sentence: "已结案的货损与短少理赔金额占投保货运总价值的 0.37%。",
      },
    },
    {
      filename: "12-冬季应急预案.md",
      kind: "markdown",
      pages: 7,
      topicIndex: 11,
      fact: {
        id: "folder-12",
        figure: "542",
        documentFilename: "12-冬季应急预案.md",
        sentence: "北方中转场站常备 542 吨液体除冰剂储备，以应对严寒天气下的干线中断。",
      },
    },
  ],
};

export const EVERYDAY_EDIT_PARAGRAPHS: Record<PromptLang, readonly string[]> = {
  en: [
    "Meridian Logistics closed the third quarter with 14 active sorting hubs and $51.8 million in operating revenue, reflecting steady volume across coastal lanes. On-time linehaul arrivals reached 95.2% after overnight dispatch windows were adjusted.",
    "Warehouse leasing commitments now span 410,000 square meters across six coastal cities, with average bay occupancy holding at 87.5%. Two automated pallet sorters entered service in September at a combined installation cost of $3.9 million.",
    "During the course of the recent multi-month regional modernization review that was carried out by our engineering and operations committees across every participating service area, the leadership team formally set aside a total capital allocation of $18.4 million in order to thoroughly refurbish 19 older cross-dock loading facilities, with the explicit operational aim of reducing peak afternoon turnaround delays by 27% while simultaneously bringing 320 newly trained night-shift specialists onto the active scheduling roster before the winter freight surge begins.",
    "Fuel hedging contracts cover 64% of projected diesel consumption through March, locking in an average benchmark rate of $1.18 per liter. Coastal vessel charters added 11 weekly sailings to absorb seasonal port congestion.",
    "Customer satisfaction surveys collected 2,840 completed responses from enterprise shippers, yielding a net score of 74 points. Claims resolution averaged 6.5 business days from initial dockside report to final credit note.",
    "Capital reserves finished the reporting period at $29.6 million with total long-term debt reduced by $4.2 million since January. Audit reviews across all 9 regional accounting units closed without material adjustments.",
  ],
  zh: [
    "子午线物流第三季度在 14 个在运营分拨枢纽实现营业收入 5180 万元，沿海干线货量保持平稳。调整夜间调度窗口后，干线准点到达率升至 95.2%。",
    "目前六个沿海城市的仓储租赁总面积达到 410,000 平方米，平均库位利用率稳定在 87.5%。九月新增投产两套自动托盘分拣系统，合计安装投入 390 万元。",
    "在工程委员会与运营委员会历时数月共同推进并覆盖全部参评服务片区的区域现代化专项复核工作过程中，管理层经过多轮内部评审后正式核定并专项划拨了总计 1840 万元的资本改造预算，用于对现有的 19 座建成年代较早的越库装卸站点实施全面翻新与设备升级，从而明确实现将午后高峰时段的车辆周转延误压缩 27% 的核心运营目标，同时在冬季货运高峰正式到来之前为排班体系补充 320 名已完成专项实训的夜班调度与装卸专员。",
    "燃油套期保值合同已覆盖截至明年三月 64% 的预计柴油消耗量，锁定均价为每升 8.18 元。沿海班轮包舱业务每周新增 11 个航次，以缓解季节性港口拥堵。",
    "企业货主满意度问卷共回收有效答卷 2,840 份，净推荐得分达到 74 分。货损理赔从码头首报至最终冲账的平均结案周期为 6.5 个工作日。",
    "本报告期末资本储备余额为 2960 万元，自一月以来长期债务累计压降 420 万元。全部 9 个区域核算单元的年度审计复核均已完成，无重大调账事项。",
  ],
};

export const EVERYDAY_EDIT_SHORTENED_THIRD: Record<PromptLang, string> = {
  en: "Leadership allocated $18.4 million to refurbish 19 older cross-dock facilities, aiming to cut afternoon turnaround delays by 27% and add 320 trained night-shift specialists before winter.",
  zh: "管理层划拨 1840 万元翻新 19 座老旧越库站点，目标将午后高峰周转延误降低 27%，并在冬季前补充 320 名夜班专员。",
};
