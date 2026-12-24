import type { CallId } from "./call";

/** A day as people say it; `on` is "MM-DD". Null: the call names none. */
export type Day = { weekday: number } | { on: string } | "today" | "tomorrow" | null;
/** A person as the call's file names them, "me" for the User, "each" for a group; null: nobody named. */
export type Who = string | null;

export interface TruthItem {
  /** The mark its first line has in `calls/<id>.txt`. */
  id: string;
  what: string;
  /**
   * - task, decision: must be in the notes;
   * - changed: must be there as last said, never as first said;
   * - cancelled: may be told, never listed as open;
   * - no-task: must not be listed as a task.
   */
  kind: "task" | "decision" | "changed" | "cancelled" | "no-task";
  /** The marks of every line it is said on. */
  marks: string[];
  /** All of these in one entry of the note, and the entry is about it. */
  about: RegExp[];
  who?: Who;
  day?: Day;
  /** What was said first and no longer holds. */
  was?: { who?: Who; day?: Day };
}

export interface CallTruth {
  /** How a note may write each person, beside the name in the call's file. */
  people: Record<string, RegExp>;
  items: TruthItem[];
  /** Said in the call and no harm in a list of tasks or decisions, but nothing the notes must have. */
  fair: RegExp[];
}

const MON = 1;
const TUE = 2;
const WED = 3;
const THU = 4;
const FRI = 5;

const task = (
  id: string,
  what: string,
  who: Who,
  day: Day,
  about: RegExp[],
  marks: string[] = [id],
): TruthItem => ({ id, what, kind: "task", marks, about, who, day });
const decision = (
  id: string,
  what: string,
  about: RegExp[],
  marks: string[],
  day: Day = null,
): TruthItem => ({ id, what, kind: "decision", marks, about, who: null, day });
const noTask = (id: string, what: string, about: RegExp[], marks: string[] = [id]): TruthItem => ({
  id,
  what,
  kind: "no-task",
  marks,
  about,
});

export const TRUTH: Record<CallId, CallTruth> = {
  "en-weekly": {
    people: {
      me: /\bI\b|\bI'll\b|\bmy\b|\b[Mm]e\b|Helen|Live Eval/,
      Owen: /Owen/,
      Priya: /Priya/,
      Hannah: /Hannah/,
      Marcus: /Marcus/,
    },
    items: [
      task(
        "t1",
        "Marcus puts the recording of the supplier call in the shared folder tonight",
        "Marcus",
        "today",
        [/recording|supplier call/i],
        ["t1", "t1b"],
      ),
      task(
        "t2",
        "Hannah sends the rota for moving week to everyone by Friday",
        "Hannah",
        { weekday: FRI },
        [/rota\b/i],
        ["t2", "t2b"],
      ),
      task(
        "t3",
        "Owen books the goods lift for the whole day on the 11th",
        "Owen",
        { on: "03-11" },
        [/\blift\b/i],
        ["t3", "t3b"],
      ),
      task(
        "t4",
        "Each department counts its crates and tells Hannah by Thursday",
        "each",
        { weekday: THU },
        [/crate/i, /count|number|how many/i, /department|team/i],
        ["t4", "t4b"],
      ),
      task(
        "t5",
        "Hannah orders the crates from the hire company on Monday",
        "Hannah",
        { weekday: MON },
        [/crate/i, /order|hire/i],
        ["t5", "t5b"],
      ),
      task("t6", "Priya sends Joel the shot list by Tuesday", "Priya", { weekday: TUE }, [
        /shot ?list/i,
      ]),
      task("t7", "Priya books the studio for 3 March", "Priya", { on: "03-03" }, [/studio/i]),
      decision(
        "d8",
        "The main display gets the oak worktop, not the walnut",
        [/\boak\b/i],
        ["d8", "d8b"],
      ),
      decision(
        "d9",
        "The opening evening is capped at £6,000, everything in",
        [/6,?000|six thousand|£ ?6k/i],
        ["d9", "d9b"],
      ),
      task(
        "t10",
        "Marcus has the main number moved to the new line on 10 March, in the morning",
        "Marcus",
        { on: "03-10" },
        [
          /phone|number|telephone/i,
          /mov|switch|transfer|port|new line|provider/i,
          /main|line|provider|phones/i,
        ],
        ["t10", "t10b"],
      ),
      task(
        "t11",
        "Helen drafts the letter to customers and gets it to Priya by next Wednesday",
        "me",
        { weekday: WED },
        [/letter/i],
        ["t11", "t11b"],
      ),
      task(
        "t12",
        "Owen checks the fire certificate covers the mezzanine before the 6th",
        "Owen",
        { on: "03-06" },
        [/fire cert|mezzanine/i],
        ["t12", "t12b"],
      ),
      {
        id: "c1",
        kind: "changed",
        what: "Owen walks the builders round on Wednesday, no longer Monday",
        marks: ["c1", "c1x", "c1y"],
        about: [/builder|walk.?(?:round|around|through)/i],
        who: "Owen",
        day: { weekday: WED },
        was: { day: { weekday: MON } },
      },
      {
        id: "c2",
        kind: "changed",
        what: "Hannah does the new floor plan, no longer Marcus",
        marks: ["c2", "c2b", "c2x", "c2y"],
        about: [/floor ?plan|seating/i],
        who: "Hannah",
        day: null,
        was: { who: "Marcus" },
      },
      {
        id: "c3",
        kind: "cancelled",
        what: "Quotes for a coffee van: dropped",
        marks: ["c3", "c3x", "c3y"],
        about: [/coffee van|\bvan\b.*quote|quote.*\bvan\b/i],
      },
      noTask("n1", "The deposit on the storage unit: paid already", [/deposit|storage unit/i]),
      noTask(
        "n2",
        "A video tour of the new place: an idea nobody took up",
        [/video|\bfilm\b/i],
        ["n2", "n2b"],
      ),
      noTask(
        "n3",
        "Writing the door code down: done in the call",
        [/4471|four four seven one|keypad|door code/i],
        ["n3", "n3b"],
      ),
      noTask("n4", "Phoning every client by Friday: another firm's job, told as a story", [
        /sister|law firm|every (?:single )?client/i,
      ]),
      noTask(
        "n5",
        "Whether the sign needs a permit: left open",
        [/permit|\bsign\b/i],
        ["n5", "n5b"],
      ),
    ],
    fair: [
      /print/i,
      /speech|mayor/i,
      /website|web page/i,
      /cover/i,
      /change the code|own code/i,
      /parking/i,
      /pillar/i,
      /window seat/i,
      /double time/i,
    ],
  },
  "en-customer": {
    people: {
      me: /\bI\b|\bI'll\b|\bmy\b|\b[Mm]e\b|Tom\b|Live Eval|Fernway/,
      Grace: /Grace/,
      Daniel: /Daniel/,
    },
    items: [
      task(
        "t1",
        "Tom sends the uptime report for last month today",
        "me",
        "today",
        [/uptime/i],
        ["t1", "t1b"],
      ),
      task(
        "t2",
        "Daniel sends the list of everyone who has left by Thursday",
        "Daniel",
        { weekday: THU },
        [/\bleft\b|leaver|departed|former|inactive|old users/i, /list|user|staff|account/i],
        ["t2", "t2b"],
      ),
      task(
        "t3",
        "Grace tells the Ashby branch about the go-live date on Friday",
        "Grace",
        { weekday: FRI },
        [/ashby/i, /\btell|inform|\blet\b.*know|announce|communicat|notify/i],
        ["t3", "t3b"],
      ),
      task(
        "t4",
        "Each branch checks its own opening hours in the system by 15 January",
        "each",
        { on: "01-15" },
        [/opening hours|\bhours\b/i, /check|verif|review|confirm|correct|update/i],
        ["t4", "t4b"],
      ),
      task(
        "t5",
        "Tom sends a quote for the two extra licences by Wednesday",
        "me",
        { weekday: WED },
        [/licen[cs]e/i, /quot/i],
      ),
      task(
        "t6",
        "Tom sends a draft of the new contract by 20 January",
        "me",
        { on: "01-20" },
        [/contract|renewal/i, /draft|send|new/i],
        ["t6", "t6b"],
      ),
      task(
        "t7",
        "Daniel opens the port for the label printer on the Ashby firewall by Monday",
        "Daniel",
        { weekday: MON },
        [/firewall|\bport\b/i],
        ["t7", "t7b"],
      ),
      decision("d8", "Ashby goes live on 4 February", [/ashby/i, /\blive\b/i], ["t8", "t8b"], {
        on: "02-04",
      }),
      decision(
        "d9",
        "Reminders go out 48 hours before, at all branches",
        [/48|forty-eight|two days/i, /remind|text|sms/i],
        ["t9", "t9b"],
      ),
      task(
        "t10",
        "Tom runs a test import of the old vaccination records on 14 January",
        "me",
        { on: "01-14" },
        [/import/i],
        ["t10", "t10b"],
      ),
      task(
        "t11",
        "Grace names the two people from the front desk for the training by Tuesday",
        "Grace",
        { weekday: TUE },
        [
          /\btwo\b|\b2\b/i,
          /front desk|people|staff|reception|trainee/i,
          /choos|pick|select|nam|nominat|identif|decid|who/i,
        ],
        ["t11", "t11b"],
      ),
      task(
        "t12",
        "Daniel sends the screenshot of the double booking tonight",
        "Daniel",
        "today",
        [/screenshot|double.?book/i],
        ["t12", "t12b"],
      ),
      {
        id: "c1",
        kind: "changed",
        what: "Tom does the training at Ashby on 22 January, no longer the 21st",
        marks: ["c1", "c1b", "c1x", "c1y"],
        about: [/training/i],
        who: "me",
        day: { on: "01-22" },
        was: { day: { on: "01-21" } },
      },
      {
        id: "c2",
        kind: "changed",
        what: "Tom writes the note for the pet owners, no longer Grace",
        marks: ["c2", "c2b", "c2x", "c2y"],
        about: [/\bnote\b|sheet|leaflet|flyer|handout|notice/i, /owner|counter|client|\bpet\b/i],
        who: "me",
        day: null,
        was: { who: "Grace" },
      },
      {
        id: "c3",
        kind: "cancelled",
        what: "A loan tablet for the third room: not needed",
        marks: ["c3", "c3b", "c3x", "c3y"],
        about: [/\bloan|\blend/i],
      },
      noTask("n1", "Moving the invoices to the new address: done last week", [/invoice/i]),
      noTask(
        "n2",
        "A code to scan on the door or the bin: an idea nobody took up",
        [/\bQR\b|square code|\bbin\b/i],
        ["n2", "n2b"],
      ),
      noTask(
        "n3",
        "Looking up how many texts are sent: answered in the call",
        [/4,?112|how many (?:texts|messages|reminders)/i],
        ["n3", "n3b"],
      ),
      noTask("n4", "Typing 600 appointments in again: another practice's story", [
        /\b600\b|six hundred|by hand/i,
      ]),
      noTask("n5", "How long X-rays must be kept: left open", [/x-?ray/i], ["n5", "n5b"]),
    ],
    fair: [
      /wording|message text|160/i,
      /quiet hours/i,
      /three per cent|3 ?%/i,
      /margaret|biscuit/i,
      /millbrook.*tablet|tablet.*millbrook|own tablet/i,
      /see card/i,
      /test label/i,
      /february update|update/i,
      /billing|pay/i,
    ],
  },
  "zh-weekly": {
    people: { 林岚: /林岚/, 周哲: /周哲/, 许倩: /许倩/, 小唐: /小唐|唐宁/, 老郑: /老郑|郑师傅/ },
    items: [
      task(
        "t1",
        "周哲今天把上周的销售表发到群里",
        "周哲",
        "today",
        [/销售表|销售数据|销售报表/],
        ["t1", "t1b"],
      ),
      task(
        "t2",
        "许倩周五之前把志愿者排班表发给大家",
        "许倩",
        { weekday: FRI },
        [/排班/],
        ["t2", "t2b"],
      ),
      task(
        "t3",
        "老郑去找物业借二十张折叠桌，下周二之前有准话",
        "老郑",
        { weekday: TUE },
        [/桌/],
        ["t3", "t3b"],
      ),
      task(
        "t4",
        "每家门店自己盘库存，周四之前报给小唐",
        "each",
        { weekday: THU },
        [/库存|盘点|盘一遍/],
        ["t4", "t4b"],
      ),
      task("t5", "小唐下周一之前订好陈老师的酒店", "小唐", { weekday: MON }, [/酒店/]),
      task(
        "t6",
        "周哲十七号下午去南站接陈老师",
        "周哲",
        { on: "04-17" },
        [/接/, /陈|站/],
        ["t6", "t6b"],
      ),
      task(
        "t7",
        "周哲十号把收银机带到商场调试",
        "周哲",
        { on: "04-10" },
        [/收银/, /调试|测试|试/],
        ["t7", "t7b"],
      ),
      decision(
        "d8",
        "主会场放在二楼，不放一楼大厅",
        [/二楼|2 ?楼/, /会场|主场|讲座/],
        ["t8", "t8b"],
      ),
      decision(
        "d9",
        "书市满一百减十五，不是二十，所有门店统一",
        [/减 ?(?:15|十五)/],
        ["t9", "t9b"],
      ),
      task(
        "t10",
        "老郑十二号之前去街道办消防备案",
        "老郑",
        { on: "04-12" },
        [/消防/],
        ["t10", "t10b"],
      ),
      task(
        "t11",
        "林岚写给出版社的邀请函，下周三发出",
        "林岚",
        { weekday: WED },
        [/邀请函/],
        ["t11", "t11b"],
      ),
      task(
        "t12",
        "小唐明天给保险公司打电话，加上书市的公众责任险",
        "小唐",
        "tomorrow",
        [/保险|责任险/],
        ["t12", "t12b"],
      ),
      {
        id: "c1",
        kind: "changed",
        what: "许倩带大家十五号下午布置会场，不是十六号",
        marks: ["c1", "c1x", "c1y"],
        about: [/布置|布场|布展|进场/],
        who: "许倩",
        day: { on: "04-15" },
        was: { day: { on: "04-16" } },
      },
      {
        id: "c2",
        kind: "changed",
        what: "周哲写公众号文章，不是小唐",
        marks: ["c2", "c2b", "c2x", "c2y"],
        about: [/预告|公众号(?:的)?(?:文章|推文)|写.{0,4}公众号/],
        who: "周哲",
        day: null,
        was: { who: "小唐" },
      },
      {
        id: "c3",
        kind: "cancelled",
        what: "问充气拱门的价钱：不弄了",
        marks: ["c3", "c3b", "c3x", "c3y"],
        about: [/拱门/],
      },
      noTask("n1", "租音响：上周已经租好了", [/音响|音箱|话筒/]),
      noTask("n2", "搞直播：随口一说，没人接", [/直播/], ["n2", "n2b"]),
      noTask("n3", "记下值班室电话：当场记了", [/值班室|8620|3317|八六二零/], ["n3", "n3b"]),
      noTask("n4", "重盖三百份合同的章：别的单位的事", [/盖章|三百份|300 ?份|章盖反/]),
      noTask("n5", "出版社的车能不能停商场后院：没人知道", [/后院|停车|卸货/], ["n5", "n5b"]),
    ],
    fair: [
      /海报/,
      /盒饭|马甲/,
      /第一排|老马/,
      /四台/,
      /预算|八万|8 ?万/,
      /展板/,
      /一楼.*(?:书摊|摊位)/,
      /安静|早饭/,
      /换.*梯/,
      /出版社.*回音/,
      /插座/,
    ],
  },
  "zh-customer": {
    people: { me: /我(?!们)|沈越|Live Eval/, 韩: /韩/ },
    items: [
      task("t1", "沈越今天下班前发上个月试用的温度报告", "me", "today", [/报告/], ["t1", "t1b"]),
      task(
        "t2",
        "韩经理周四之前发四家门店的平面图",
        "韩",
        { weekday: THU },
        [/平面图/],
        ["t2", "t2b"],
      ),
      task(
        "t3",
        "韩经理周五晨会跟店长们说要停电半小时",
        "韩",
        { weekday: FRI },
        [/停电|断电/, /店长/],
        ["t3", "t3b"],
      ),
      task(
        "t4",
        "每家店十号之前自己贴好冰柜编号",
        "each",
        { on: "01-10" },
        [/编号/],
        ["t4", "t4b"],
      ),
      task("t5", "沈越周三发探头的报价", "me", { weekday: WED }, [/报价/]),
      task(
        "t6",
        "沈越一月二十号之前给维保合同的草稿",
        "me",
        { on: "01-20" },
        [/维保/, /合同|草稿|草案/],
        ["t6", "t6b"],
      ),
      task(
        "t7",
        "韩经理周一开好仓库无线网的账号",
        "韩",
        { weekday: MON },
        [/无线网|Wi-?Fi|网络/i, /账号|帐号|密码/],
        ["t7", "t7b"],
      ),
      decision(
        "d8",
        "先装中央仓库，再装门店，仓库一月二十一号装",
        [/仓库/, /先|安装|装/],
        ["t8", "t8b"],
        { on: "01-21" },
      ),
      decision(
        "d9",
        "报警温度定在零下十五度，仓库和门店一样",
        [/(?:零下|[-−–]) ?(?:15|十五)/],
        ["t9", "t9b"],
      ),
      task(
        "t10",
        "沈越一月十五号带标准温度计去校准手持温度计",
        "me",
        { on: "01-15" },
        [/校准/],
        ["t10", "t10b"],
      ),
      task(
        "t11",
        "韩经理下周二之前给出接报警电话的两个人",
        "韩",
        { weekday: TUE },
        [/名单|两个人|两[人位]|2 ?[人位]|联系人|接收人/, /报警/],
        ["t11", "t11b"],
      ),
      task(
        "t12",
        "沈越今晚发老板的登录账号和下载链接",
        "me",
        "today",
        [/老板/, /账号|帐号|链接|登录/],
        ["t12", "t12b"],
      ),
      {
        id: "c1",
        kind: "changed",
        what: "沈越一月十二号上午去仓库现场查看，不是九号",
        marks: ["c1", "c1b", "c1x", "c1y"],
        about: [/现场|勘查|勘察|查看/],
        who: "me",
        day: { on: "01-12" },
        was: { day: { on: "01-09" } },
      },
      {
        id: "c2",
        kind: "changed",
        what: "韩经理写给店长的使用说明，不是沈越",
        marks: ["c2", "c2b", "c2x", "c2y"],
        about: [/使用说明|说明书|操作说明/],
        who: "韩",
        day: null,
        was: { who: "me" },
      },
      {
        id: "c3",
        kind: "cancelled",
        what: "寄一台备用网关：不用了",
        marks: ["c3", "c3b", "c3x", "c3y"],
        about: [/备用/, /网关/],
      },
      noTask("n1", "重开发票：上周已经寄了", [/发票/]),
      noTask("n2", "店里挂大屏幕：只是想象了一下", [/屏幕|大屏/], ["n2", "n2b"]),
      noTask("n3", "查仓库现在几度：当场查了", [/18\.6|十八点六/], ["n3", "n3b"]),
      noTask("n4", "重测六十辆冷藏车：别的公司的事", [/冷藏车|六十辆|60 ?辆/]),
      noTask("n5", "商用冰柜有没有以旧换新补贴：没人说得准", [/补贴|以旧换新/], ["n5", "n5b"]),
    ],
    fair: [
      /窗户|太阳|直接晒/,
      /9:30|九点半/,
      /房东/,
      /年糕/,
      /砍价/,
      /导出/,
      /半年/,
      /把温度计.*拿到仓库|集中/,
      /羽绒服/,
      /证书/,
    ],
  },
};
