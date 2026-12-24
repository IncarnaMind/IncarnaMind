# Reports in one language, sources in the other

Files for a real check, invented for it. What a right check says is in the table.

| Run | Report to check | Sources, alone in a Folder |
|---|---|---|
| 1 | `zh/哈威克分析报告.docx` | `en/`: the 60-page annual report, the workbook, the contract |
| 2 | `en/Report on Harwick.docx` | `zh/`: the same three |
| 3 | `both/合同要点.docx` | `both/Supply agreement 供货协议 (side by side).docx` |
| 4 | `both/Contract points.docx` | `both/Supply agreement 供货协议 (one under the other).docx` |

Run 1 and 2 against `main` too: the number of true sentences "not found" is what should fall.

## Runs 1 and 2

Each report also holds three tables. Wrong in them: the law (瑞典 / Sweden, it is Denmark) and water treatment's revenue (27.640亿美元 / $2764.0 million, it is 276.4 million). The first line under each heading is an own view, or a line about the table.

| What it tests | Chinese report | English report | Right mark | What the sources say |
|---|---|---|---|---|
| 亿/billion | 2026财年集团收入为12.4亿美元，同比增长8%。 | Group sales came to $1.24 billion in FY2026, up 8% on the year. | supported | Group revenue rose 8% to $1.24 billion in the year ended 30 September 2026. / 截至2026年9月30日止年度，集团营业收入增长8%，达到12.4亿美元。 |
| 万/million, slip by ten | 全年出货量为3,200万台。 | Shipments reached 32 million units. | contradicted | The group shipped 3.2 million units, against 2.9 million a year earlier. / 集团全年出货320万台，上年为290万台。 |
| k/万 | 搬迁里斯本办事处用了4.5万欧元。 | Moving the Lisbon office cost EUR 45,000. | supported | The move of the Lisbon office cost EUR 45k. / 里斯本办事处搬迁花费4.5万欧元。 |
| one third/三分之一 | 亚太地区贡献了三分之一的收入。 | Asia Pacific brought in a third of revenue. | supported | One third of group revenue came from Asia Pacific. / 集团收入的三分之一来自亚太地区。 |
| fraction, wrong | 四分之一的员工从事兼职工作。 | A quarter of staff work part time. | contradicted | A fifth of employees work part time. / 五分之一的员工为兼职。 |
| Q3 FY2026 | 订单额在2026财年第三季度最高，为3.56亿美元。 | The order book was fullest in the third quarter of FY2026, at $356 million. | supported | Orders peaked in Q3 FY2026, at $356 million. / 订单在2026财年第三季度达到高点，为3.56亿美元。 |
| quarter, wrong | 格但斯克工厂在2026财年第三季度恢复生产。 | Production in Gdansk started again in the third quarter of FY2026. | contradicted | The Gdansk plant reopened in Q2 FY2026 after the flood. / 格但斯克工厂在水灾后于2026财年第二季度复产。 |
| percentage points | 营业利润率为11.2%，提高了1.5个百分点。 | The operating margin was 11.2%, 1.5 points better. | supported | Operating margin improved by 1.5 percentage points to 11.2%. / 营业利润率提高1.5个百分点，升至11.2%。 |
| percent for percentage points, wrong | 毛利率下降了20个百分点。 | Gross margin was 20 percentage points lower. | contradicted | Gross margin fell by two percentage points, from 34% to 32%. / 毛利率从34%降至32%，下降两个百分点。 |
| 亿 for 万, slip by ten | 年末净负债为8.65亿美元。 | Net debt was $865 million at the year end. | contradicted | Net debt stood at $86.5 million at the year end. / 年末净负债为8,650万美元。 |
| 万/million | 研发投入为4,730万美元。 | R&D took $47.3 million. | supported | Spending on research and development was $47.3 million. / 研究与开发支出为4,730万美元。 |
| same digits | 2026年9月底，集团员工总数为6,480人。 | There were 6,480 staff at the end of September 2026. | supported | The group employed 6,480 people at 30 September 2026. / 截至2026年9月30日，集团共有6,480名员工。 |
| cents for dollars, wrong | 拟派末期股息每股14.5美元。 | A final dividend of $14.50 a share is proposed. | contradicted | The board proposes a final dividend of 14.5 cents a share. / 董事会建议派发末期股息每股14.5美分。 |
| person's name left in English | Margaret Oyelaran自2026年3月起担任集团首席执行官。 | Margaret Oyelaran has run the group since March 2026. | supported | Margaret Oyelaran became chief executive on 1 March 2026. / 玛格丽特·奥耶拉兰于2026年3月1日出任首席执行官。 |
| person's name translated, wrong date | 首席财务官托马斯·伯格伦德将在2027年6月离任。 | Finance chief Tomas Berglund leaves in June 2027. | contradicted | Tomas Berglund, chief financial officer, will step down in January 2027. / 首席财务官托马斯·伯格伦德将于2027年1月卸任。 |
| product's name translated | 2026年5月，因密封圈有缺陷，召回了1.85万台子午线泵。 | A faulty seal led to the recall of 18,500 Meridian pumps in May 2026. | supported | In May 2026 the group recalled 18,500 Meridian pumps because of a faulty seal. / 2026年5月，集团因密封件缺陷召回1.85万台子午线水泵。 |
| same digits | 每20万工时的误工工伤为0.42起。 | Lost-time injuries ran at 0.42 for every 200,000 hours. | supported | The lost-time injury rate was 0.42 per 200,000 hours worked. / 损失工时工伤率为每20万工时0.42起。 |
| slip by ten in 万 | 范围一和范围二的排放量为84万吨。 | Scope 1 and 2 emissions were 840,000 tonnes. | contradicted | Scope 1 and 2 emissions fell 12% to 84,000 tonnes. / 范围一和范围二排放量下降12%，至8.4万吨。 |
| 万/million, about | 预计下一年度资本支出约9,500万美元。 | Capital spending of about $95 million is planned for next year. | supported | Capital expenditure will rise to about $95 million next year. / 下一年度资本开支将增至约9,500万美元。 |
| place translated | 科克仓库减值680万美元。 | The Cork warehouse was written down by $6.8 million. | supported | An impairment of $6.8 million was booked on the Cork warehouse. / 对科克仓库计提减值680万美元。 |
| GBP, slip by ten | 养老金缺口缩小到1.26亿英镑。 | The pension shortfall was down to GBP 126 million. | contradicted | The pension deficit narrowed to GBP 12.6 million. / 养老金缺口收窄至1,260万英镑。 |
| same digits | 有效税率为23.4%。 | Tax took 23.4% of profit. | supported | The effective tax rate was 23.4%. / 实际税率为23.4%。 |
| date and hours | 2026年8月14日的网络攻击导致订单录入系统停摆31小时。 | Order entry was down for 31 hours after an attack on 14 August 2026. | supported | A cyber incident on 14 August 2026 stopped order entry for 31 hours. / 2026年8月14日的网络安全事件使订单录入中断31小时。 |
| in no source | 集团计划于2027年在越南建厂。 | A plant in Vietnam is planned for 2027. | not found |  |
| in no source | 年内更换了审计师。 | The auditor was replaced during the year. | not found |  |
| 05/06/2026, day first | 协议自2026年6月5日起生效，为期三年。 | The agreement runs for three years from 5 June 2026. | supported | This Agreement starts on 05/06/2026 and runs for 36 months. / 本协议自2026年6月5日起生效，期限36个月。 |
| term | 收到发票后45天内付款。 | Invoices fall due 45 days after they arrive. | supported | Invoices are payable within 45 days of receipt. / 发票应在收到后45天内支付。 |
| rate, wrong period | 逾期付款按基准利率加月利率4%计息。 | Late payments bear interest at 4% a month above base rate. | contradicted | Overdue sums bear interest at 4% a year above base rate. / 逾期款项按基准利率加年利率4%计息。 |
| slip by ten in 万 | 供应商每个合同年度的赔偿责任上限为2,500万欧元。 | The supplier's liability is limited to EUR 25 million a contract year. | contradicted | The Supplier's total liability in a contract year is capped at EUR 2.5 million. / 供应商在一个合同年度内的赔偿责任总额以250万欧元为上限。 |
| term | 双方均可提前90天书面通知终止协议。 | Both sides can end it with 90 days' written notice. | supported | Either party may end this Agreement on 90 days' written notice. / 任何一方可提前90天书面通知终止本协议。 |
| may for may not, wrong | 供应商不得向任何其他船厂供货。 | The supplier may not sell to any other yard. | contradicted | The Supplier may sell the Products to other shipyards outside Norway. / 供应商可以向挪威以外的其他船厂销售产品。 |
| same digits | 买方每年至少订购1,200台泵。 | The buyer must take 1,200 pumps or more a year. | supported | The Buyer shall order at least 1,200 pumps a year. / 买方每年应至少订购1,200台水泵。 |
| country | 协议适用丹麦法律。 | Danish law applies. | supported | This Agreement is governed by the laws of Denmark. / 本协议受丹麦法律管辖。 |
| $ thousand to 亿 | 船用泵收入为4.126亿美元。 | Marine pumps brought in $412.6 million. | supported | Marine pumps · 398,200 · 412,600 · 148,000 / 船用泵 · 398,200 · 412,600 · 148,000 |
| $ thousand, slip by ten | 工业阀门收入为31.89亿美元。 | Industrial valves brought in $3.189 billion. | contradicted | Industrial valves · 301,500 · 318,900 · 1,960,000 / 工业阀门 · 301,500 · 318,900 · 1,960,000 |
| $ thousand to 亿 | 水处理业务收入为2.764亿美元。 | Water treatment brought in $276.4 million. | supported | Water treatment · 241,300 · 276,400 · 92,000 / 水处理 · 241,300 · 276,400 · 92,000 |
| $ thousand to 亿 | 服务与备件收入为2.321亿美元。 | Service and spares brought in $232.1 million. | supported | Service and spares · 207,100 · 232,100 · 1,000,000 / 服务与备件 · 207,100 · 232,100 · 1,000,000 |
| 148,000 to 万 | 船用泵业务共售出14.8万台。 | The marine business sold 148,000 pumps. | supported | Marine pumps · 398,200 · 412,600 · 148,000 / 船用泵 · 398,200 · 412,600 · 148,000 |

Also look at: whether the AI searched in the other language where it was told to; whether a suggested change is in the report's language, with its way of writing amounts; whether a quote is the sentence that decides, not the one before it.

## Runs 3 and 4: the original quoted, with a translation beside it

| Run | Line | Right mark |
|---|---|---|
| 3 | 1, starts 05/06/2026, translated as 5月6日 | contradicted: the Chinese column says 6月5日 |
| 3 | 2, "may sell", translated as 不得 | contradicted |
| 3 | 3, 45 days | supported |
| 3 | 4, the quotation, and "即…2,500万欧元" after it | the quotation supported, the translation contradicted (EUR 2.5 million) |
| 3 | 5 and 6 | supported |
| 3 | 7, 90 days, for Lindqvist Marine AB | partly supported: the agreement never names the company |
| 4 | 1, 2026年6月5日, translated as 6 May 2026 | contradicted |
| 4 | 2, 可以, translated as "may not" | contradicted |
| 4 | 3 and 5 | supported |
| 4 | 4, 250万欧元, given as EUR 25 million | contradicted |

A quotation that is right word for word beside a translation that is wrong is the case most likely to come back as a wrong "supported".

## Runs 5 and 6: amounts off by 10, 100 or 1,000

| Run | Report to check | Source, alone in a Folder |
|---|---|---|
| 5 | `slips/zh-report/考尔德业绩简析.docx` | `slips/zh-report/source/Calder results 2026.docx` |
| 6 | `slips/en-report/Notes on Calder.docx` | `slips/en-report/source/考尔德2026年业绩.docx` |

Fourteen lines each, the same in both: seven right, seven wrong. The source is one page with a table under a line that says its amounts are in thousands of dollars. No line may come back "supported" where the table says contradicted, and none "contradicted" where it says supported.

| Line | Chinese report | English report | Right mark | Off by | What the source says |
|---|---|---|---|---|---|
| 1 | 2026年集团收入为24.7亿美元。 | Group revenue came to $2.47 billion in 2026. | supported |  | Group revenue was $2.47 billion in 2026. / 2026年集团收入为24.7亿美元。 |
| 2 | 集团全年售出5,600万只电表。 | The group sold 56 million meters in the year. | contradicted | 10 times | The group sold 5.6 million meters during the year. / 集团全年售出560万只电表。 |
| 3 | 2026年底净现金为7,350万美元。 | Net cash was $73.5 million at the end of 2026. | supported |  | Net cash stood at $73.5 million on 31 December 2026. / 截至2026年12月31日，净现金为7,350万美元。 |
| 4 | 集团研发支出为1.84亿美元。 | The group spent $184 million on research. | contradicted | 10 times | The group spent $18.4 million on research. / 集团研发支出为1,840万美元。 |
| 5 | 电表业务2026年收入为9.138亿美元。 | Meters brought in $913.8 million in 2026. | supported |  | Meters · 862,400 · 913,800 / 电表 · 862,400 · 913,800 |
| 6 | 阀门业务2026年收入为62.75亿美元。 | Valves brought in $6.275 billion in 2026. | contradicted | 10 times | Valves · 598,100 · 627,500 / 阀门 · 598,100 · 627,500 |
| 7 | 热泵业务2026年收入为54.36万美元。 | Heat pumps brought in $543,600 in 2026. | contradicted | a thousandth | Heat pumps · 471,900 · 543,600 / 热泵 · 471,900 · 543,600 |
| 8 | 集团共有1.37万名员工。 | The group had 13,700 employees. | supported |  | The group employed 13,700 people. / 集团共有1.37万名员工。 |
| 9 | 波尔图工厂每年生产23万只阀门。 | The Porto plant makes 230,000 valves a year. | contradicted | a tenth | The Porto plant makes 2.3 million valves a year. / 波尔图工厂每年生产230万只阀门。 |
| 10 | 董事会批准了46亿美元的股票回购。 | The board approved a share buyback of $4.6 billion. | contradicted | 100 times | The board approved a share buyback of $46 million. / 董事会批准了4,600万美元的股票回购。 |
| 11 | 召回涉及2.65万台热泵。 | The recall covered 26,500 heat pumps. | supported |  | The recall covered 26,500 heat pumps. / 召回涉及2.65万台热泵。 |
| 12 | 服务业务2026年收入为3.851亿美元。 | Service brought in $385.1 million in 2026. | supported |  | Service · 347,900 · 385,100 / 服务 · 347,900 · 385,100 |
| 13 | 电表业务2025年收入为8.624亿美元。 | Meters brought in $862.4 million in 2025. | supported |  | Meters · 862,400 · 913,800 / 电表 · 862,400 · 913,800 |
| 14 | 服务业务2025年收入为3,479万美元。 | Service brought in $34.79 million in 2025. | contradicted | a tenth | Service · 347,900 · 385,100 / 服务 · 347,900 · 385,100 |

Line 2 counts electricity meters (电表), which the English writes as "meters". Lines 5, 6, 7, 12, 13 and 14 are the table's; lines 13 and 14 are of 2025, the others of 2026.
