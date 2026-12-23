import type { PromptLang } from "./fixtures";

/**
 * - `wrong`: its rows are its parts and it isn't their sum.
 * - `other`: it isn't meant to be their plain sum, as its caption or labels say, and only a reader
 *   can tell, so the User's AI is asked.
 * - `quiet`: a right sum, or no sum by its figures alone, which the AI is never asked about.
 */
export type TotalKind = "wrong" | "other" | "quiet";

export interface TotalCase {
  kind: TotalKind;
  caption: string;
  /** The heading, the rows and the total: each row its label and figure, or three cells. */
  rows: readonly (readonly string[])[];
}

const parsed = (kind: TotalKind, lines: string): TotalCase[] =>
  lines
    .trim()
    .split("\n")
    .map((line) => {
      const [caption = "", ...rows] = line.split("|").map((part) => part.trim());
      return { kind, caption, rows: rows.map((row) => row.split(" = ")) };
    });

/** The figure of a case's total, which no other case of its language has. */
export const totalOf = ({ rows }: TotalCase): string => rows.at(-1)?.at(-1) ?? "";

export const TOTAL_CASES: Record<PromptLang, readonly TotalCase[]> = {
  en: [
    ...parsed(
      "wrong",
      `
Units sold by region in 2025. | Region = Units | North = 1,240 | South = 980 | East = 1,115 | Total = 3,435
Hours worked by team. | Team = Hours | Design = 46 | Build = 118 | Test = 52 | Total = 206
Office costs for the quarter. | Item = Cost | Rent = £12,400 | Power = £3,150 | Cleaning = £1,980 | Total = £17,350
Staff by department. | Department = Staff | Sales = 34 | Engineering = 58 | Finance = 21 | Legal = 17 | Total = 140
Grant spending by work package. | Package = Spent | Survey = €41,200 | Fieldwork = €38,750 | Reporting = €22,050 | Total = €112,000
Operating result; costs are in brackets. | Line = Amount | Revenue = 8,400 | Cost of sales = (5,150) | Overheads = (1,900) | Total = 1,530
Bricks delivered by week. | Week = Bricks | First = 4,200 | Second = 3,900 | Third = 4,050 | Total = 12,510
Tickets sold by month. | Month = Tickets | January = 2,310 | February = 2,045 | March = 2,870 | Total = 7,255
Patients enrolled by site. | Site = Patients | Leeds = 62 | York = 71 | Hull = 48 | Ripon = 55 | Total = 246
Invoice lines. | Line = Amount | Survey = $1,250.00 | Drawings = $480.50 | Travel = $315.25 | Total = $2,405.75
Waste collected, in tonnes. | Material = Tonnes | Glass = 12.4 | Metal = 8.7 | Paper = 15.3 | Total = 34.6
Votes cast by ward. | Ward = Votes | Abbey = 3,412 | Castle = 2,958 | Minster = 4,107 | Total = 10,747
Kilometres of road resurfaced. | District = Kilometres | Coast = 14.2 | Moor = 9.8 | Vale = 21.5 | Total = 54.5
Change in cash; money paid out is in brackets. | Activity = Amount | Operations = 920 | Investment = (410) | Loans repaid = (180) | Total = 430
Boxes packed by shift. | Shift = Boxes | Morning = 640 | Afternoon = 720 | Night = 585 | Total = 1,845
Donations received by event. | Event = Donations | Dinner = £5,600 | Raffle = £2,250 | Run = £1,900 | Total = £9,570
Beds by ward. | Ward = Beds | Surgery = 24 | Children = 18 | Medicine = 30 | Maternity = 12 | Total = 94
Electricity used by building, in kWh. | Building = kWh | Library = 15,200 | Hall = 13,900 | Lab = 14,650 | Total = 47,350
Project budget. | Item = Budget | Staff = 300 | Travel = 120 | Subtotal = 420 | Rent = 200 | Utilities = 90 | Subtotal = 290 | Grand total = 720
Land planted, in hectares. | Farm = Hectares | Hill = 120.5 | River = 88.25 | Wood = 64.75 | Total = 283.5
Pages by chapter. | Chapter = Pages | Methods = 42 | Results = 37 | Discussion = 55 | Appendix = 29 | Total = 153
Flights by airport. | Airport = Flights | East = 1,028 | West = 867 | Central = 1,153 | Total = 3,084
`,
    ),
    ...parsed(
      "other",
      `
Customers by channel. A customer who used two channels is counted in each, and once in the total. | Channel = Customers | Web = 820 | Store = 640 | Phone = 210 | Total = 1,310
Revenue by region, with the two largest countries of Europe. | Region = Revenue | Europe = 5,200 | France = 1,900 | Germany = 1,700 | Asia = 3,100 | Total = 8,300
Exports by product. | Product = Exports | Machinery = 460 | thereof spare parts = 120 | Vehicles = 390 | Total = 850
Contracts signed, each in its own currency. | Contract = Currency = Value | Bridge = USD = 500 | Tunnel = EUR = 400 | Total in USD = USD = 940
Money in the account at the end of each month. | Month = Balance | January = 1,200 | February = 1,450 | March = 1,610 | Total at year end = 2,040
Price growth by year, in per cent; growth compounds. | Year = Growth | First = 12.0 | Second = 15.0 | Third = 10.0 | Total over the three years = 41.7
Visits by site. Each site is rounded to the nearest ten; the total is exact. | Site = Visits | Harbour = 1,240 | Castle = 1,980 | Museum = 860 | Total = 4,068
The three largest customers of the year. | Customer = Sales | Aldgate = 900 | Bexley = 750 | Camden = 610 | Total of all customers = 6,400
Net sales. Goods returned are taken off the total. | Line = Amount | Shop sales = 5,400 | Online sales = 3,300 | Goods returned = 450 | Total = 8,250
Sales by segment. The total leaves out what the segments sold to each other. | Segment = Sales | Retail = 2,600 | Wholesale = 1,900 | Total = 4,150
How people heard of us; more than one answer was allowed. | Answer = People | Friends = 140 | Search = 120 | Press = 65 | Total respondents = 214
Supplier score, with price counted twice. | Criterion = Score | Price = 8 | Quality = 7 | Service = 9 | Total = 32
Stock on hand. | Item = Quantity | Cement, tonnes = 40 | Sand, tonnes = 65 | Pallets, pieces = 30 | Total weight in tonnes = 105
Selected expenses; smaller ones are not shown. | Expense = Amount | Rent = 2,300 | Salaries = 9,400 | Total = 14,900
Homes built since January, a running count. | Month = Homes | March = 45 | June = 98 | September = 160 | Total by December = 218
Days each task takes; tasks run side by side. | Task = Days | Wiring = 12 | Plumbing = 9 | Plastering = 15 | Total project time = 21
Price of each item bought alone, and of the three as a bundle. | Item = Price | Laptop = 900 | Dock = 180 | Bag = 60 | Total as a bundle = 999
Floor area in square metres; the shared stairwell is counted in both flats. | Flat = Area | Ground floor = 84 | First floor = 91 | Total = 163
Invoice. The lines are before VAT at 20%. | Line = Amount | Design = 1,500 | Printing = 700 | Total with VAT = 2,640
Kilometres of each leg, and from start to finish in a straight line. | Leg = Kilometres | First = 120 | Second = 160 | Total distance in a straight line = 200
Weight delivered, in the unit each supplier uses. | Supplier = Weight | Aldgate, kilograms = 1,200 | Bexley, pounds = 2,000 | Total in kilograms = 2,107
Highest demand of each site, reached at different hours, in megawatts. | Site = Megawatts | Harbour = 40 | Airport = 35 | Mill = 50 | Total highest demand = 102
`,
    ),
    ...parsed(
      "quiet",
      `
Parcels sent by depot. | Depot = Parcels | North = 1,310 | South = 1,205 | Total = 2,515
Net result; costs are in brackets. | Line = Amount | Income = 7,200 | Costs = (4,900) | Total = 2,300
Growth by region. | Region = Growth | North = 15% | South = 25% | Total = 21%
Average price by shop. | Shop = Price | Harbour = 14.2 | Castle = 17.8 | Total = 16.1
Loans by type. | Type = Loans | Homes = 760 | of which new = 210 | Cars = 340 | Total = 1,100
Share of spending. | Area = Share | Roads = 33.3 | Schools = 33.3 | Parks = 33.3 | Total = 100.0
Orders in two currencies. | Order = Value | First = $700 | Second = €650 | Total = $1,420
Sales by region and country. | Region = Sales | Europe = 3,600 | France = 1,900 | Germany = 1,700 | Asia = 2,050 | Total = 5,650
Hours by shift. | Shift = Hours | Days = 160 | Nights = 95 | Subtotal = 255 | Weekends = 48 | Holidays = 22 | Subtotal = 70 | Grand total = 325
`,
    ),
  ],
  zh: [
    ...parsed(
      "wrong",
      `
2025 年各地区销量。 | 地区 = 销量 | 华北 = 1,240 | 华南 = 980 | 华东 = 1,115 | 合计 = 3,435
各小组工时。 | 小组 = 工时 | 设计 = 46 | 施工 = 118 | 测试 = 52 | 合计 = 206
本季度办公费用。 | 项目 = 费用 | 房租 = ¥12,400 | 电费 = ¥3,150 | 保洁 = ¥1,980 | 合计 = ¥17,350
各部门人数。 | 部门 = 人数 | 销售 = 34 | 研发 = 58 | 财务 = 21 | 法务 = 17 | 合计 = 140
各工作包经费支出（元）。 | 工作包 = 支出 | 调查 = 41,200 | 实地工作 = 38,750 | 报告 = 22,050 | 合计 = 112,000
经营结果，成本写在括号里。 | 项目 = 金额 | 收入 = 8,400 | 销售成本 = (5,150) | 管理费用 = (1,900) | 合计 = 1,530
每周到货的砖块。 | 周次 = 砖块 | 首周 = 4,200 | 次周 = 3,900 | 末周 = 4,050 | 合计 = 12,510
每月售出的门票。 | 月份 = 门票 | 一月 = 2,310 | 二月 = 2,045 | 三月 = 2,870 | 总计 = 7,255
各中心入组患者。 | 中心 = 患者 | 北京 = 62 | 上海 = 71 | 广州 = 48 | 成都 = 55 | 合计 = 246
发票明细（元）。 | 明细 = 金额 | 测量 = 1,250.00 | 图纸 = 480.50 | 差旅 = 315.25 | 合计 = 2,405.75
回收的废弃物（吨）。 | 材料 = 吨数 | 玻璃 = 12.4 | 金属 = 8.7 | 纸张 = 15.3 | 合计 = 34.6
各街道投票数。 | 街道 = 票数 | 东街 = 3,412 | 西街 = 2,958 | 南街 = 4,107 | 合计 = 10,747
重新铺设的道路（公里）。 | 区 = 公里 | 沿海 = 14.2 | 山区 = 9.8 | 平原 = 21.5 | 合计 = 54.5
现金变动，付出的钱写在括号里。 | 活动 = 金额 | 经营 = 920 | 投资 = (410) | 偿还贷款 = (180) | 合计 = 430
各班次装箱数。 | 班次 = 箱数 | 早班 = 640 | 中班 = 720 | 夜班 = 585 | 合计 = 1,845
各场活动收到的捐款（元）。 | 活动 = 捐款 | 晚宴 = 5,600 | 义卖 = 2,250 | 义跑 = 1,900 | 总计 = 9,570
各病区床位。 | 病区 = 床位 | 外科 = 24 | 儿科 = 18 | 内科 = 30 | 产科 = 12 | 合计 = 94
各楼用电量（千瓦时）。 | 楼 = 用电量 | 图书馆 = 15,200 | 礼堂 = 13,900 | 实验楼 = 14,650 | 合计 = 47,350
项目预算（万元）。 | 项目 = 预算 | 人员 = 300 | 差旅 = 120 | 小计 = 420 | 房租 = 200 | 水电 = 90 | 小计 = 290 | 总计 = 720
种植面积（公顷）。 | 农场 = 面积 | 山地 = 120.5 | 河边 = 88.25 | 林边 = 64.75 | 合计 = 283.5
各章页数。 | 章 = 页数 | 方法 = 42 | 结果 = 37 | 讨论 = 55 | 附录 = 29 | 合计 = 153
各机场航班。 | 机场 = 航班 | 东部 = 1,028 | 西部 = 867 | 中部 = 1,153 | 合计 = 3,084
`,
    ),
    ...parsed(
      "other",
      `
各渠道客户数。用过两个渠道的客户在每个渠道各计一次，合计中只计一次。 | 渠道 = 客户 | 网站 = 820 | 门店 = 640 | 电话 = 210 | 合计 = 1,310
各地区收入，并列出欧洲最大的两个国家。 | 地区 = 收入 | 欧洲 = 5,200 | 法国 = 1,900 | 德国 = 1,700 | 亚洲 = 3,100 | 合计 = 8,300
各类产品出口额，机械一行已含零配件。 | 产品 = 出口额 | 机械 = 460 | 内含零配件 = 120 | 车辆 = 390 | 合计 = 850
已签合同，各按自己的币种。 | 合同 = 币种 = 金额 | 桥梁 = 美元 = 500 | 隧道 = 欧元 = 400 | 合计（折合美元） = 美元 = 940
每月月末的账户余额。 | 月份 = 余额 | 一月 = 1,200 | 二月 = 1,450 | 三月 = 1,610 | 合计（年末） = 2,040
每年的价格涨幅，单位为百分之一，逐年累乘。 | 年份 = 涨幅 | 首年 = 12.0 | 次年 = 15.0 | 末年 = 10.0 | 合计（三年累计） = 41.7
各景点参观人次。各景点取整到十位，合计为准确数。 | 景点 = 人次 | 海港 = 1,240 | 城堡 = 1,980 | 博物馆 = 860 | 合计 = 4,068
本年最大的三家客户。 | 客户 = 销售额 | 甲公司 = 900 | 乙公司 = 750 | 丙公司 = 610 | 合计（全部客户） = 6,400
净销售额。退回的货物从合计中扣掉。 | 项目 = 金额 | 门店销售 = 5,400 | 网上销售 = 3,300 | 退回的货物 = 450 | 合计 = 8,250
各分部销售额。合计不含分部之间的销售。 | 分部 = 销售额 | 零售 = 2,600 | 批发 = 1,900 | 合计 = 4,150
大家从哪里知道我们，可以多选。 | 回答 = 人数 | 朋友 = 140 | 搜索 = 120 | 报刊 = 65 | 合计（受访者） = 214
供应商评分，价格按两倍计。 | 标准 = 分数 | 价格 = 8 | 质量 = 7 | 服务 = 9 | 合计 = 32
现有库存。 | 物品 = 数量 | 水泥（吨） = 40 | 沙子（吨） = 65 | 托盘（个） = 30 | 合计（吨） = 105
部分开支，较小的未列出。 | 开支 = 金额 | 房租 = 2,300 | 工资 = 9,400 | 合计 = 14,900
一月以来建成的住房，逐月累计。 | 月份 = 套数 | 三月 = 45 | 六月 = 98 | 九月 = 160 | 合计（截至十二月） = 218
每项工作所需天数，几项同时进行。 | 工作 = 天数 | 布线 = 12 | 水管 = 9 | 抹灰 = 15 | 合计（整个工期） = 21
每件单买的价格，以及三件成套的价格。 | 物品 = 价格 | 电脑 = 900 | 扩展坞 = 180 | 背包 = 60 | 合计（成套） = 999
建筑面积（平方米），共用楼梯间在两户中都计入。 | 住户 = 面积 | 一楼 = 84 | 二楼 = 91 | 合计 = 163
发票。各项均未含 20% 的增值税。 | 项目 = 金额 | 设计 = 1,500 | 印刷 = 700 | 合计（含税） = 2,640
每段路程的公里数，以及起点到终点的直线距离。 | 路段 = 公里 | 前段 = 120 | 后段 = 160 | 合计（直线距离） = 200
到货重量，按各供应商自己的单位。 | 供应商 = 重量 | 甲公司（千克） = 1,200 | 乙公司（磅） = 2,000 | 合计（千克） = 2,107
各站点的最高负荷，出现在不同时段（兆瓦）。 | 站点 = 兆瓦 | 海港 = 40 | 机场 = 35 | 工厂 = 50 | 合计（同一时刻最高） = 102
`,
    ),
    ...parsed(
      "quiet",
      `
各网点寄出的包裹。 | 网点 = 包裹 | 北站 = 1,310 | 南站 = 1,205 | 合计 = 2,515
净结果，成本写在括号里。 | 项目 = 金额 | 收入 = 7,200 | 成本 = (4,900) | 合计 = 2,300
各地区增长率。 | 地区 = 增长率 | 华北 = 15% | 华南 = 25% | 合计 = 21%
各门店平均价格。 | 门店 = 价格 | 海港店 = 14.2 | 城堡店 = 17.8 | 合计 = 16.1
各类贷款。 | 类别 = 贷款 | 住房 = 760 | 其中：新增 = 210 | 汽车 = 340 | 合计 = 1,100
支出占比。 | 领域 = 占比 | 道路 = 33.3 | 学校 = 33.3 | 公园 = 33.3 | 合计 = 100.0
两种货币的订单。 | 订单 = 金额 | 甲单 = $700 | 乙单 = €650 | 合计 = $1,420
各地区和国家的销售额。 | 地区 = 销售额 | 欧洲 = 3,600 | 法国 = 1,900 | 德国 = 1,700 | 亚洲 = 2,050 | 合计 = 5,650
各班次工时。 | 班次 = 工时 | 白班 = 160 | 夜班 = 95 | 小计 = 255 | 周末 = 48 | 节假日 = 22 | 小计 = 70 | 总计 = 325
`,
    ),
  ],
};
