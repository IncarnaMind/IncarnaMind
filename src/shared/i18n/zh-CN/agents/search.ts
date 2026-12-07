import type { messages as english } from "../../en/agents/search";

export const messages = {
  "agents.search.clipped":
    "该段落已截断以控制长度：请调用 read_passages 并把 passageId 设为“{passageId}”分段读取。",
  "agents.search.emptyScope": "这里没有可搜索的内容：所搜索的文件夹里没有文档。",
  "agents.search.fromPastEnd.one":
    "from 为 {from} 时没有结果：这次搜索共有 1 条结果，从 0 开始编号。",
  "agents.search.fromPastEnd.other":
    "from 为 {from} 时没有结果：这次搜索共有 {count} 条结果，从 0 开始编号。",
  "agents.search.left.one":
    "本页还有 1 条结果放不下：请把 from 设为 {from} 再次调用 search，或缩小搜索范围、调用 read_passages 读取文档。",
  "agents.search.left.other":
    "本页还有 {count} 条结果放不下：请把 from 设为 {from} 再次调用 search，或缩小搜索范围、调用 read_passages 读取文档。",
  "agents.search.moreWords": "其余 {count} 个词",
  "agents.search.noDocumentHoldsAll": "没有一篇文档同时包含{words}；以下结果仅匹配其中部分词语。",
  "agents.search.noWordsHeld": "所搜索的文档中都不包含{words}。",
  "agents.search.otherLanguages":
    "搜索范围内的文档包含 {languages}。搜索最适合使用文档本身的语言，请改用对应语言再搜一次。",
  "agents.search.pastEnd": "第 {page} 页已超出搜索结果的最后一页（第 {last} 页）。",
  "agents.search.someWordsMissing": "所搜索的文档中都不包含{words}；以下结果仅匹配其余词语。",
  "agents.search.phraseInPart":
    "第 {phrase} 个短语只搜索了前 {sentences} 句：一次调用最多搜索 {sentences} 句。请在另一次调用中搜索其余的句子。",
  "agents.search.phrasesClipped":
    "“{document}”中找到的句子没有全部放下：more 是其余的句数；用更长的短语可以找得更少。",
  "agents.search.phrasesForgotten":
    "这一页之前的各页已不再保留，例如在多次其他搜索之后：请用相同的 phrases 从 0 重新调用 search。",
  "agents.search.phrasesSame": "相同的 phrases",
  "agents.search.phrasesSameFolders": "相同的 phrases 和 folderIds",
  "agents.search.phrasesLeft":
    "还有 {count} 个文档未列出：请用{same}并把 from 设为 {from} 再次调用 search。",
  "agents.search.phrasesScanned":
    "目前已读取 {total} 个文档中的 {read} 个（上方各短语计数仅覆盖这 {read} 个）：请用{same}并把 from 设为 {from} 再次调用 search，继续读取其余文档。",
  "agents.search.phrasesScannedLeft.one":
    "目前已读取 {total} 个文档中的 {read} 个（上方各短语计数仅覆盖这 {read} 个），其中还有 1 个匹配文档未列出：请用{same}并把 from 设为 {from} 再次调用 search 继续。",
  "agents.search.phrasesScannedLeft.other":
    "目前已读取 {total} 个文档中的 {read} 个（上方各短语计数仅覆盖这 {read} 个），其中还有 {count} 个匹配文档未列出：请用{same}并把 from 设为 {from} 再次调用 search 继续。",
  "agents.search.phrasesNone":
    "这些文档中没有句子含有 {phrases}：请少写几个词，只写这类句子都有的词，不写会变化的名称和数字。",
  "agents.search.phrasesTooMuch":
    "要查找的内容太多，无法一次查完：请用 folderIds 缩小到更少的文件夹。",
  "agents.search.phrasesUnsearched.one":
    "给出的 {given} 个短语中，第 {first} 个没有搜索：一次调用最多搜索 {phrases} 个短语，合计不超过 {sentences} 句。请在另一次调用中搜索这个短语。",
  "agents.search.phrasesUnsearched.other":
    "给出的 {given} 个短语中，第 {first} 至第 {last} 个没有搜索：一次调用最多搜索 {phrases} 个短语，合计不超过 {sentences} 句。请在另一次调用中搜索这些短语。",
  "agents.search.stopped": "搜索在完成前被停止了。",
} satisfies Record<keyof typeof english, string>;
