import type { messages as english } from "../../en/agents/check";

export const messages = {
  "agents.check.againOver.one":
    "这份笔记正在进行的核对已在任务 {task} 下给出 1 个句子，并保存了它的结果，这个结果依然有效。again: true（如本次调用）会重新判断每个句子，仅在用户要求重新核对这份笔记时使用。如要继续正在进行的核对，请不带 again 调用 check_mind_yourself。",
  "agents.check.againOver.other":
    "这份笔记正在进行的核对已在任务 {task} 下给出 {given} 个句子，并保存了其中 {count} 个句子的结果，这些结果依然有效。again: true（如本次调用）会重新判断每个句子，仅在用户要求重新核对这份笔记时使用。如要继续正在进行的核对，请不带 again 调用 check_mind_yourself。",
  "agents.check.againOverTasks":
    "这份笔记正在进行的核对已在 {tasks} 个任务下（最后一个是 {task}）给出 {given} 个句子，并保存了其中 {count} 个句子的结果，这些结果依然有效。again: true（如本次调用）会重新判断每个句子，仅在用户要求重新核对这份笔记时使用。如要继续正在进行的核对，请不带 again 调用 check_mind_yourself。",
  "agents.check.againStands":
    "第 {sentences} 句在这一页给出之后开始的重新核对每个句子中已有结果，这些结果依然有效；这次交回的这些句子的结果未保存。",
  "agents.check.againStands.one":
    "第 {sentences} 句在这一页给出之后开始的重新核对每个句子中已有结果，这个结果依然有效；这次交回的该句结果未保存。",
  "agents.check.againUntracked":
    "IncarnaMind 没有记录这次重新核对每个句子时已判断了哪些句子，因此不能说这次核对已完成。请把 again 设为 true 调用 check_mind_yourself 继续：它会重新给出每个句子。",
  "agents.check.allGiven":
    "这篇笔记的句子都已交给同时核对它的其他运行，没有留给你的句子了。除非用户要求更详细的说明，否则回复一句简短的话即可。",
  "agents.check.alreadyReported": "第 {sentences} 句已在这次核对中交回过结果。",
  "agents.check.alreadyReported.one": "第 {sentences} 句已在这次核对中交回过结果。",
  "agents.check.beyondReach":
    "这篇笔记的核对范围包含未与这个智能体共享的文件夹中的文档，因此不能为它核对。用户可以在 IncarnaMind 中核对。",
  "agents.check.changeCitation":
    "第 {sentences} 句的修改没有保留：其中含有引用标记（[:…] 或 [cite:…]）。修改只写句中的文字，引用留在原处。如需给出修改，请为这句重新交回同样的结论，修改中不带标记。",
  "agents.check.changeLineBreak":
    "第 {sentences} 句的修改没有保留：其中有换行。修改只写一句话，在同一行内。如需给出修改，请为这句重新交回同样的结论，修改写在一行内。",
  "agents.check.changeNotOnce":
    "第 {sentences} 句的修改没有保留：要替换的文字没有在句中恰好出现一次。如需给出修改，请为这句重新交回同样的结论，replace 照句中原文逐字复制。",
  "agents.check.changeObject":
    "第 {sentences} 句的修改没有保留：其中含有句中代表引用或数字的占位字符。如需给出修改，请为这句重新交回同样的结论，只写它前后的文字。",
  "agents.check.changeSame":
    "第 {sentences} 句的修改没有保留：替换后的文字与原文相同。这句无需再做什么。",
  "agents.check.changeTakesNone":
    "第 {sentences} 句的修改没有保留：这个结论的句子不需要修改。这句无需再做什么。",
  "agents.check.changeTooLong":
    "第 {sentences} 句的修改没有保留：它比一句话能有的长度更长（{max} 个字符）。如需给出修改，请为这句重新交回同样的结论，只改这一句。",
  "agents.check.changedCites":
    "第 {sentences} 句未标记，因为读取之后{documents}的相关段落有了改动。请带 cited: true 重新读取{documents}后再交回结果。",
  "agents.check.changedCites.fallbackDocument": "该文档",
  "agents.check.changedCites.one":
    "第 {sentences} 句未标记，因为读取之后{documents}的该段落有了改动。请带 cited: true 重新读取{documents}后再交回结果。",
  "agents.check.changedFiles":
    "第 {sentences} 句未标记，因为读取之后{documents}有了改动。新版本在 {files}：请重新读取这些文件后再交回结果。",
  "agents.check.changedFiles.one":
    "第 {sentences} 句未标记，因为读取之后{documents}有了改动。新版本在 {files}：请重新读取该文件后再交回结果。",
  "agents.check.chosenOmitted": "这篇笔记搜索范围中的部分文档未参与搜索。",
  "agents.check.chosenOmitted.all": "这篇笔记搜索范围中的文档无法在这里搜索。",
  "agents.check.citedDeleted":
    "你处理期间已删除：{documents}。第 {sentences} 句未标记；请改引其他文档，或不标记这些句子。",
  "agents.check.citedDeleted.one":
    "你处理期间已删除：{documents}。第 {sentences} 句未标记；请改引其他文档，或不标记这一句。",
  "agents.check.citedUnshared":
    "已不再与你共享：{documents}。第 {sentences} 句未标记；请改引其他文档，或不标记这些句子。",
  "agents.check.citedUnshared.one":
    "已不再与你共享：{documents}。第 {sentences} 句未标记；请改引其他文档，或不标记这一句。",
  "agents.check.citesItself":
    "第 {n} 句尚未标记：“{document}”就是正在核对的文件，或它的副本、早先的草稿，不能给自己作依据。请重新交回第 {n} 句：引用另一份文档，或回答 “partly supported”或“not found”。",
  "agents.check.citesItself.ended":
    "第 {n} 句已标为未核对：重新交回时仍然引用“{document}”，它不能作这句话的依据。请继续处理其余句子。",
  "agents.check.citesItself.ownFile":
    "第 {n} 句尚未标记：“{document}”是 IncarnaMind 自己写出的文件，核对时不作依据。请重新交回第 {n} 句：引用另一份文档，或回答 “partly supported”或“not found”。",
  "agents.check.claimsLeft.one": "还有 1 条核对结果放不下：调用 read_mind 可查看笔记中的标记。",
  "agents.check.claimsLeft.other":
    "还有 {count} 条核对结果放不下：调用 read_mind 可查看笔记中的标记。",
  "agents.check.consent":
    "IncarnaMind 的 AI 模型尚未获准用于核对。请改用 check_mind_yourself 核对这篇笔记；如需 IncarnaMind 自己核对，用户在 IncarnaMind 中核对一篇笔记即可允许。",
  "agents.check.conversationOnly": "请在这篇笔记的对话中启动核对。",
  "agents.check.conversationUnavailable": "已连接的 AI 都无法在后台运行这次核对。",
  "agents.check.counted":
    "这次核对已完成，标记已显示在笔记中：counts 是笔记页面现在统计的结果。请告知用户这些数字（不要自己另行计数）以及需要留意的句子；除非用户要求更详细的说明，否则用简短一句话回复即可。",
  "agents.check.countedStands":
    "这次核对的每个结果都有效，之前各页的与最后一页的一样：每个结果都是基于 IncarnaMind 给出的句子判断的，即使这些句子可能已不在你的上下文中。请就整篇笔记回复用户。",
  "agents.check.countedUnseen.one":
    "这次核对已完成，标记已显示在笔记中：counts 是你能看到的笔记结果。其中 1 个句子由用户用你无法读取的文档核对过：counts 把它计为未核对，但用户的页面会显示它的结果。请告知用户这些数字（不要自己另行计数），并说明页面上会显示这一句的结果；除非用户要求更详细的说明，否则用简短一句话回复即可。",
  "agents.check.countedUnseen.other":
    "这次核对已完成，标记已显示在笔记中：counts 是你能看到的笔记结果。其中 {count} 个句子由用户用你无法读取的文档核对过：counts 把它们计为未核对，但用户的页面会显示它们的结果。请告知用户这些数字（不要自己另行计数），并说明页面上会显示这些句子的结果；除非用户要求更详细的说明，否则用简短一句话回复即可。",
  "agents.check.editedInConversation":
    "第 {sentences} 句或相关上下文在提交结果前有改动，原结果未保留。",
  "agents.check.editedInConversation.one":
    "第 {sentences} 句或相关上下文在提交结果前有改动，原结果未保留。",
  "agents.check.evidenceCite.incomplete": "“{document}”上的引用（范围不完整）",
  "agents.check.evidenceCite.plain": "“{document}”上的引用",
  "agents.check.evidenceCite.unit": "“{document}”上的引用（第 {from} 单元）",
  "agents.check.evidenceCite.units": "“{document}”上的引用（第 {from}–{to} 单元）",
  "agents.check.evidenceUnkept":
    "第 {n} 句尚未标记，因为{cite}无法保留；请用 cite 或 run_analysis 重新引用该段落，再重新交回第 {n} 句。",
  "agents.check.evidenceUnkept.ended":
    "第 {n} 句已标为未核对，因为{cite}无法保留；请继续处理其余句子。",
  "agents.check.explainInChinese":
    "第 {sentences} 句已经标记，但说明是英文，而这篇笔记是中文。请用同一个 task 再交回同样的结果来替换，结论和引用不变，每条 explanation 用中文写成一句平实的话；引文、标题和名称可以照文档原文保留。",
  "agents.check.explainInChineseToo":
    "这一句的说明是英文：请用中文写成一句平实的话，与所核对的内容语言一致。",
  "agents.check.explainInEnglishToo":
    "这一句的说明是中文：请用英文写成一句平实的话，与所核对的内容语言一致。",
  "agents.check.explainInEnglish":
    "第 {sentences} 句已经标记，但说明是中文，而这篇笔记是英文。请用同一个 task 再交回同样的结果来替换，结论和引用不变，每条 explanation 用英文写成一句平实的话；引文、标题和名称可以照文档原文保留。",
  "agents.check.failed": "IncarnaMind 无法核对这篇笔记：{message}",
  "agents.check.framingChanged":
    "第 {sentences} 句上方的上下文在交回前已变动，这些结果未保留。请重新调用 check_mind_yourself 核对。",
  "agents.check.framingChanged.one":
    "第 {sentences} 句上方的上下文在交回前已变动，这条结果未保留。请重新调用 check_mind_yourself 核对。",
  "agents.check.framingChanged.shared":
    "第 {sentences} 句上方的上下文在交回前已变动，这些结果未保留，请重新抽取核对。",
  "agents.check.framingChanged.shared.one":
    "第 {sentences} 句上方的上下文在交回前已变动，这条结果未保留，请重新抽取核对。",
  "agents.check.handleChanged":
    "读取之后“{document}”的该段落有了改动；请带 cited: true 重新读取“{document}”。",
  "agents.check.holds.one": "IncarnaMind 保存了这次核对的 1 个结果，对应{sentences}。",
  "agents.check.holds.other": "IncarnaMind 保存了这次核对的 {count} 个结果，对应{sentences}。",
  "agents.check.holdsCountOfTask.one": "任务 {task} 的 1 句",
  "agents.check.holdsCountOfTask.other": "任务 {task} 的 {count} 句",
  "agents.check.holdsCounted": "IncarnaMind 保存了这次核对的 {count} 个结果，对应{sentences}。",
  "agents.check.holdsGiven.one":
    "IncarnaMind 已在这次核对之前的一个结果中完整给出这个句子，你的程序之后可能已把那个结果从视图中清除。如果它判为有依据或矛盾，其结果基于一条 IncarnaMind 在文档中找到了引文的引用，或经 IncarnaMind 确认的 run_analysis 结果或计算过程。这个结果依然有效：不要再次判断这个句子，也不要告诉用户它存疑。",
  "agents.check.holdsGiven.other":
    "IncarnaMind 已在这次核对之前的结果中完整给出这些句子，你的程序之后可能已把那些结果从视图中清除。其中判为有依据或矛盾的结果，都基于 IncarnaMind 在文档中找到了引文的引用，或经 IncarnaMind 确认的 run_analysis 结果或计算过程。这些结果依然有效：不要再次判断这些句子，也不要告诉用户它们存疑。",
  "agents.check.holdsOfTask": "任务 {task} 的第 {numbers} 句",
  "agents.check.holdsOfTasks":
    "IncarnaMind 保存了这次核对的 {count} 个结果，对应它的 {tasks} 个任务中的句子。",
  "agents.check.left.one":
    "为免结果过长，还有 1 个引用没有列出：请用同样的文本再次调用 check_citations，from 设为 {from}。",
  "agents.check.left.other":
    "为免结果过长，还有 {count} 个引用没有列出：请用同样的文本再次调用 check_citations，from 设为 {from}。",
  "agents.check.more":
    "以下是这篇笔记接下来的句子，附有 task 和段落：按同样的方式判断，再用这个 task 交给 report_check。",
  "agents.check.nextDrawFailed":
    "这次交回的结果已写入，但搜索文档以加载下一批句子失败；请调用 check_mind_yourself 继续。",
  "agents.check.nextOfCheck.last.one":
    "以下是这次核对共 {total} 句中的最后 1 句，在它自己的任务 {task} 下编号为第 {numbers} 句：请判断后先用这个 task 调用 report_check 交回再回复，交回后不再有剩余句子。",
  "agents.check.nextOfCheck.last.other":
    "以下是这次核对共 {total} 句中的最后 {count} 句，在它们自己的任务 {task} 下编号为第 {numbers} 句：请判断后先用这个 task 调用 report_check 全部交回再回复，交回后不再有剩余句子。",
  "agents.check.nextOfCheck.more.one":
    "以下是这次核对共 {total} 句中的下一句，在它自己的任务 {task} 下编号为第 {numbers} 句（其后还剩 {left} 句）：请判断后用这个 task 调用 report_check 交回。",
  "agents.check.nextOfCheck.more.other":
    "以下是这次核对共 {total} 句中的接下来 {count} 句，在它们自己的任务 {task} 下编号为第 {numbers} 句（其后还剩 {left} 句）：请判断后用这个 task 调用 report_check 全部交回。",
  "agents.check.nextOfCheck.one":
    "以下是这次核对共 {total} 句中的下一句，在它自己的任务 {task} 下编号为第 {numbers} 句。",
  "agents.check.nextOfCheck.other":
    "以下是这次核对共 {total} 句中的接下来 {count} 句，在它们自己的任务 {task} 下编号为第 {numbers} 句。",
  "agents.check.nextOnCall":
    "这篇笔记的下一句太长，无法随这次交回的结果一起给出。请调用 {call} 获取这一句。",
  "agents.check.nextPageFailed":
    "这次交回的结果已写入，但无法给出这篇笔记接下来的句子；请调用 {call} 继续。",
  "agents.check.documentsDeleted":
    "你处理期间已删除：{documents}。这篇笔记已没有可对照的文档，请告诉用户。",
  "agents.check.documentsUnshared":
    "已不再与你共享：{documents}。这篇笔记已没有可对照的文档，请告诉用户。",
  "agents.check.monthMissing":
    "没有可读取的 {months} 工作簿，因此无法用其他月份算出整个期间的数字，也不能据此说它有误。如果有文档直接写明这个期间的数字，请只引用那处原文重新交回；否则请按 not found 交回，并在说明里写出缺的是哪个月。",
  "agents.check.monthUnread": "{month}（“{name}”在，但无法读取）",
  "agents.check.noDocuments": "这篇笔记所在的文件夹里没有可对照的文档。",
  "agents.check.noDocuments.unfiled":
    "还没有可用来核对这篇笔记的文档。用户可以在 IncarnaMind 中添加。",
  "agents.check.noSentences": "这篇笔记里没有需要核对的句子，请直接告知用户。",
  "agents.check.notInTask":
    "这次交回的结果都没有保留：task {task} 没有给出第 {sentences} 句。句子的编号在整次核对中各不相同：每句请用给出它的 task 交回（{tasks}）。",
  "agents.check.notReady":
    "IncarnaMind 没有设置自己的 AI 模型来核对。请改用 check_mind_yourself 核对这篇笔记；如需 IncarnaMind 自己核对，用户可在“设置 › AI”中设置模型。",
  "agents.check.notYourTask":
    "这次交回的结果都没有保留：task {task} 不是这次核对给你的。每句请用给出它的 task 交回（{tasks}）。",
  "agents.check.heldElsewhere": "第 {sentences} 句正在由其他运行核对，结果由它标注，无需交回。",
  "agents.check.heldElsewhere.one": "第 {sentences} 句正在由其他运行核对，结果由它标注，无需交回。",
  "agents.check.notYours": "只能核对这个智能体用 create_mind 写的笔记，这篇不是它写的。",
  "agents.check.nothingLeft":
    "没有要核对的句子了：这篇笔记中需要结果的句子都已经有了结果，checked 按笔记页面的计数给出这些结果。请据此回答用户。如果要自己重新核对这些句子，用 again: true 调用 check_mind_yourself，再把结果交给 report_check：只写在回复里的结论不会改变笔记上的标记。",
  "agents.check.otherLanguage":
    "这里的文档还有 {languages} 的内容，而搜索只能找到同一种语言的文字：请用 query 搜索，给出这句话的意思在 {languages} 里的几种说法，不要用 phrases，它只能找到一字不差的原文。然后重新交回这一句。",
  "agents.check.restOfSource":
    "所给的内容只是{documents}的一部分：请先用 read_passages（cited: true）读完全文，再判断其中没有提到什么，然后重新交回这一句。",
  "agents.check.runGives":
    "这次运行没有给出 {figures}。请让运行直接给出决定这一句的数字，并在 cites 中给出代码里写的每个数字的原文；如果它已经用另一个单位给出，就照原样重新交回。",
  "agents.check.runShared":
    "读了不止一个工作表的运行只能支持一句话；只有当这些工作表属于同一种（例如每个月的“区域”表）、每个结果都用 of=['jan', 'feb'] 写明所用的输入，并且交回每句时在 figure 中写明对应结果的名称，才能支持多句。请给每句各做一次运行，只读这一句需要的工作表，数字所在的工作表放在最前面，并一起发出；或者加上 of= 重新运行一次。运行要直接给出决定这一句的数字，cites 中给出代码里写的每个数字的原文。",
  "agents.check.runMistaken":
    "从运行中取的数字 {given} 看起来属于另一项：这次运行还给出了 {own}。请用这一句自己的数字来判断，并在 figure 中写明那个结果的名称；如果它确实是这一句的数字，就照原样重新交回。",
  "agents.check.runShared.too": "同样需要单独运行一次。",
  "agents.check.offLatestPage":
    "第 {sentences} 句已不在这个任务最新的一页里，结果未保存；等之后的页面再给出这些句子时再交回。",
  "agents.check.offLatestPage.one":
    "第 {sentences} 句已不在这个任务最新的一页里，结果未保存；等之后的页面再给出它时再交回。",
  "agents.check.offerTaken": "这些句子正在由其他运行核对或已核对完成，无需再交回结果。",
  "agents.check.onlyGone":
    "用 only 指定的句子已不在笔记中，没有需要判断或报告的内容。除非用户要求，不要核对其他句子。",
  "agents.check.onlyInvalid": "only 必须是从笔记中复制的非空句子文本列表。",
  "agents.check.onlyNoMatch.one":
    "这篇笔记里没有句子匹配 only 中的：{texts}。未给出页面，也未改动任何内容。",
  "agents.check.onlyNoMatch.other":
    "这篇笔记里没有句子匹配 only 中的这些内容：{texts}。未给出页面，也未改动任何内容。",
  "agents.check.quotedRemoved":
    "{files} 对应的文档已删除；{index} 列出了现在的文件，请改从含有这段原文的文件中引用。",
  "agents.check.readSheetPartsFirst":
    "提交判断前请先读完工作簿的其余部分：请用 mindId 和 sheetsFrom: {from} 调用 check_mind_yourself（并按每个 sheetsNext 继续读取），读完后再调用 report_check。",
  "agents.check.reading": "用来核对这篇笔记的文档仍在读取中，请过一分钟再试。",
  "agents.check.reasonKeptInside": "原因保存在未与这个智能体共享的文件夹内。",
  "agents.check.redoUnconfirmed.one":
    "第 {sentences} 句排在最前：IncarnaMind 无法采用你交回的这一句的结果。判为有依据或矛盾的句子，需要一条 IncarnaMind 能确认的 cite 引用、这次核对中 run_analysis 的结果，或一份计算过程（其中每个数都出自所引原文，算式能得出所给结果），且不能来自用户自己的工作文件。",
  "agents.check.redoUnconfirmed.other":
    "第 {sentences} 句排在最前：IncarnaMind 无法采用你交回的这些句子的结果。判为有依据或矛盾的句子，需要一条 IncarnaMind 能确认的 cite 引用、这次核对中 run_analysis 的结果，或一份计算过程（其中每个数都出自所引原文，算式能得出所给结果），且不能来自用户自己的工作文件。",
  "agents.check.redoUnreported.one": "第 {sentences} 句排在最前：你交回的结果里没有这一句。",
  "agents.check.redoUnreported.other": "第 {sentences} 句排在最前：你交回的结果里没有这些句子。",
  "agents.check.references":
    "references 列出了文件参考文献中的段落。在 report_check 中给出 references：只含参考文献条目（写明一部作品的作者、题名和出处）或其一部分（例如属于上一条目的一行）的段落的 b，一条都没有时给 []。讲述发生了什么或某人发现了什么的段落是文件自己的句子，不是条目，即使它以人名和年份开头。这些会作为参考文献查询；交给你的句子照常判断，即使它也列在这里。",
  "agents.check.replyExplainInChinese":
    "第 {sentences} 句已经标记，但说明是英文，而这条回复是中文。请用同一个 task 再交回同样的结果来替换，结论和引用不变，每条 explanation 用中文写成一句平实的话；引文、标题和名称可以照文档原文保留。",
  "agents.check.replyExplainInEnglish":
    "第 {sentences} 句已经标记，但说明是中文，而这条回复是英文。请用同一个 task 再交回同样的结果来替换，结论和引用不变，每条 explanation 用英文写成一句平实的话；引文、标题和名称可以照文档原文保留。",
  "agents.check.reportAgain":
    "还有句子没有结果。重新调用 check_mind_yourself 取剩下的句子。判为有依据或矛盾的句子，需要一条 IncarnaMind 能确认的 cite 引用、这次核对中 run_analysis 的结果，或一份计算过程（其中每个数都出自所引原文，算式能得出所给结果），且不能来自用户自己的工作文件。",
  "agents.check.replacedOutsideScope":
    "第 {sentences} 句的旧版引文未保留，因为这些文档在这篇笔记的搜索范围之外。这些句子无需再做什么。",
  "agents.check.replacedOutsideScope.one":
    "第 {sentences} 句的旧版引文未保留，因为该文档在这篇笔记的搜索范围之外。这句无需再做什么。",
  "agents.check.reportAgain.shared":
    "task {task} 中还有句子没有结果：用 task {task} 把它们重新交给 report_check。判为有依据或矛盾的句子，需要一条 IncarnaMind 能确认的引用（来自 cite 或所给段落）、这次核对中 run_analysis 的结果，或一份计算过程（其中每个数都出自所引原文，算式能得出所给结果），且不能来自用户自己的工作文件。",
  "agents.check.reportLeft":
    "该报告已缩短（还有 {count} 项未列出）：请调用 check_mind_yourself 获取剩余句子。",
  "agents.check.reportNothingLeft":
    "这篇笔记没有要核对的句子了：需要结果的句子都已经有了结果。请回答用户。",
  "agents.check.reportPageFirst":
    "请先用 report_check 交回这些句子的核对结果（返回结果会给出下一页）；如果用户只问了特定句子，请传入 only。",
  "agents.check.results": "请提供 results：每个句子一条结果，最多 {max} 条。",
  "agents.check.rowsNotAnswered":
    "无法读取 rows 中的：{rows}。每一行只给一个答案：“all”或它适用的数字列表；在此之前，这些行对每个数字都生效。",
  "agents.check.rowsNotListed":
    "无法读取 rows 中的：{rows}。sheets 上方那行没有把它们列为无数字的行。只回答那行列出的行，并使用那行给出的行名。",
  "agents.check.rowsNotMap":
    "无法读取 rows：请发送一个对象，为 sheets 上方那行列出的每一行写“all”或它适用的数字。在此之前，这些行对每个数字都生效。",
  "agents.check.rowsNotRead":
    "无法读取 rows 中的：{rows}。请按 sheets 中的行名写出数字所在的行，例如“{example}”，不要写标签；无法读取的行对每个数字都生效。",
  "agents.check.rulesAlone":
    "以上是判断这篇笔记中句子的规则；下一句太长，无法和规则一起给出。请带上这个 task 调用 {call} 获取这一句。",
  "agents.check.rulesOnlyTask":
    "这次交回的结果都没有保留：task {task} 只给出了规则，没有给出句子。请带上这个 task 调用 {call} 获取句子。",
  "agents.check.rulesPart":
    "判断这篇笔记中句子的规则（第 {part}/{total} 部分）。请先带上这个 task 调用 {call} 获取下一部分，再开始判断。",
  "agents.check.rulesPartLast":
    "判断这篇笔记中句子的规则（第 {part}/{total} 部分，已给全）。请带上这个 task 调用 {call} 获取要判断的句子。",
  "agents.check.rulesRepeated": "以下规则与之前相同，在这里重复一遍，方便你对照。",
  "agents.check.rulesTooLarge":
    "核对规则太长，超出这个程序的工具结果大小限制，无法返回。请改在 IncarnaMind 中核对这篇笔记。",
  "agents.check.sentenceHeld": "第 {n} 句：“{text}”",
  "agents.check.sentenceTooLong.one": "有 1 句话太长，无法一次核对，已标为未核对。",
  "agents.check.sentenceTooLong.other": "有 {count} 句话太长，无法一次核对，已标为未核对。",
  "agents.check.sentencesLeft.one":
    "共 {total} 句，还剩 1 句：请用 report_check 提交这些结果，它的返回结果会给出接下来的句子。",
  "agents.check.sentencesLeft.other":
    "共 {total} 句，还剩 {count} 句：请用 report_check 提交这些结果，它的返回结果会给出接下来的句子。",
  "agents.check.sentencesLeftAgain.one":
    "共 {total} 句，还剩 1 句：请用 report_check 提交这些结果，它的返回结果会给出接下来的句子。这次核对中调用 check_mind_yourself 时，须把 again 设为 true。",
  "agents.check.sentencesLeftAgain.other":
    "共 {total} 句，还剩 {count} 句：请用 report_check 提交这些结果，它的返回结果会给出接下来的句子。这次核对中调用 check_mind_yourself 时，须把 again 设为 true。",
  "agents.check.sheetsDone": "工作簿的所有部分都已给出，请判断各句并调用 report_check。",
  "agents.check.sheetsFromInvalid": "sheetsFrom 必须是非负整数。",
  "agents.check.sheetsFromNoTask":
    "你目前没有这篇笔记进行中的工作簿核对任务：请先不带 sheetsFrom 调用 check_mind_yourself。",
  "agents.check.sheetsFromNotWorkbook":
    "这篇笔记不是工作簿，没有工作表分段：sheetsFrom 只用于工作簿笔记，值为结果给出的 sheetsNext。请不带 sheetsFrom 调用 check_mind_yourself 获取这篇笔记的句子；每次 report_check 的结果会给出接下来的句子。",
  "agents.check.sheetsMore":
    "工作簿内容还有后续部分：请先用 mindId 和 sheetsFrom: {from} 调用 check_mind_yourself（并按每个 sheetsNext 继续读取），读完剩余部分后再做判断。",
  "agents.check.sheetsOmitted":
    "工作表“{sheet}”：说明行 {rows} 未给出（已达 4 部分上限）；如需阅读，请用 mindId 和 sheetsFrom: {from} 调用 check_mind_yourself。",
  "agents.check.sheetsOmittedMore.one":
    "另有 1 个工作表的说明行未给出（已达 4 部分上限）；如需阅读，请用 mindId 和 sheetsFrom: {from} 调用 check_mind_yourself（并按每个 sheetsNext 继续读取）。",
  "agents.check.sheetsOmittedMore.other":
    "另有 {count} 个工作表的说明行未给出（已达 4 部分上限）；如需阅读，请用 mindId 和 sheetsFrom: {from} 调用 check_mind_yourself（并按每个 sheetsNext 继续读取）。",
  "agents.check.sheetsTaskMismatch":
    "task {task} 不属于这篇笔记：请先对这篇笔记调用 check_mind_yourself 获取它的 task。",
  "agents.check.stopped.cost-cap": "核对因达到 IncarnaMind 中设置的每月花费上限而停止。",
  "agents.check.stopped.plan-limit": "核对因达到 AI 模型套餐的限额而停止。",
  "agents.check.stopped.user": "核对在完成前已在 IncarnaMind 中被停止。",
  "agents.check.taskChanged":
    "check_mind_yourself 给出句子之后，这篇笔记有了改动。重新调用 check_mind_yourself，再交回结果。",
  "agents.check.taskHolds": "task {task} 给出的是第 {sentences} 句",
  "agents.check.taskHolds.one": "task {task} 给出的是第 {sentences} 句",
  "agents.check.taskUnknown":
    "IncarnaMind 现在没有这个任务。请调用 check_mind_yourself 获取还需判断的句子（如果你在重新核对每个句子，须把 again 设为 true），再交回结果。",
  "agents.check.tooMany": "这个智能体在过去一小时内已发起 {max} 次核对，达到上限。稍后再试。",
  "agents.check.uncitedLeft.one": "还有 1 句未附引用的句子没有列出。",
  "agents.check.uncitedLeft.other": "还有 {count} 句未附引用的句子没有列出。",
  "agents.check.unknownCites":
    "第 {sentences} 句未标记，因为所给引用不在记录中。请带 cited: true 调用 search 或 read_passages 获取新的引用标识后再交回结果。",
  "agents.check.unknownCites.one":
    "第 {sentences} 句未标记，因为所给引用不在记录中。请带 cited: true 调用 search 或 read_passages 获取新的引用标识后再交回结果。",
  "agents.check.unknownSentence": "第 {sentences} 句不在这次核对中。",
  "agents.check.unknownSentence.one": "第 {sentences} 句不在这次核对中。",
} satisfies Record<keyof typeof english, string>;
