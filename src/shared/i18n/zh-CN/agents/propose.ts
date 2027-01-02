import type { messages as english } from "../../en/agents/propose";

export const messages = {
  "agents.propose.alsoTakesOutWaits.one": "用户应用这次修改后，还会删除你没有指明的 {names}。",
  "agents.propose.alsoTakesOutWaits.other":
    "用户应用这次修改后，还会删除 {count} 个你没有指明的段落：{names}。",
  "agents.propose.alsoTookOut.one": "这次修改还删除了你没有指明的 {names}。",
  "agents.propose.alsoTookOut.other": "这次修改还删除了 {count} 个你没有指明的段落：{names}。",
  "agents.propose.bareAddAcceptedUnknown":
    "IncarnaMind 无法确定已接受的上一处修改结束的位置：请写明位置（¶N+），用 ¶0+ 写在开头，或用 ¶end+ 写在末尾。",
  "agents.propose.bareAddChanged":
    "你上次修改之后这篇笔记已有变动，无法用 ¶+ 接着写：请写明位置（¶N+），用 ¶0+ 写在开头，或用 ¶end+ 写在末尾。",
  "agents.propose.bareAddDeclined":
    "你在这篇笔记上的上一处修改已被用户拒绝，无法用 ¶+ 接着写：请写明位置（¶N+），用 ¶0+ 写在开头，或用 ¶end+ 写在末尾。",
  "agents.propose.bareAddNoRecord":
    "IncarnaMind 没有记录你在这篇笔记上的上一次调用，无法确定 ¶+ 应接在哪里：请先带 named: true 调用 read_mind 读取这篇笔记，或用 ¶0+ 写在开头、用 ¶end+ 写在末尾。",
  "agents.propose.bareAddUnknown":
    "IncarnaMind 找不到上一处修改结束的段落：请写明位置（¶N+），用 ¶0+ 写在开头，或用 ¶end+ 写在末尾。",
  "agents.propose.bareAddWaiting":
    "你在这篇笔记上的上一处修改仍在等待用户确认，无法用 ¶+ 接着写：请写明位置（¶N+），用 ¶0+ 写在开头，或用 ¶end+ 写在末尾。",
  "agents.propose.chartKeptInside": "{name} 无法在此修改。",
  "agents.propose.chartOwnFigures":
    "{name} 是自带数据的图表，无法直接改写。如需修改其中的数字，可移除 {name}（remove: true），再在 {name}+ 添加数据表格并紧接新图表，或直接告知用户。",
  "agents.propose.citationClosest":
    "未添加：{typed} 不是此处给出的引用标识。最接近的是：{closest}。请换上正确的那一个，无需再次搜索。",
  "agents.propose.citationClosestItem": "{cite}（“{quote}”，“{document}”）",
  "agents.propose.citationCantCheck":
    "未添加：无法核对该段落中的这条引文。请从下方段落原样复制更长的一段话并更新笔记：",
  "agents.propose.citationCantCheckShort": "未添加：无法核对该段落中的这条引文。",
  "agents.propose.citationHandleChanged":
    "未添加：读取之后该文档有了改动，这句话已不在原来的位置。请带 cited: true 重新读取。",
  "agents.propose.citationHandleChangedNamed":
    "未添加：读取之后“{document}”的该段落有了改动。请带 cited: true 重新读取“{document}”。",
  "agents.propose.citationInParagraph": "在 {where} 中：{text}",
  "agents.propose.citationMalformed":
    "未添加：引用标记格式有误。请使用 cited: true 返回的 [:…] 句子引用标识、[cite:passageId: 原文引文]，或 cite 返回的 [cite:…] 引用标识。",
  "agents.propose.citationNear":
    "未添加：找不到这条引用标识。你要找的是不是 {near}（“{quote}”，“{document}”）？如果这不是你要引用的句子，请带 cited: true 重新读取该段落。",
  "agents.propose.citationNearLocated":
    "未添加：找不到这条引用标识。你要找的是不是 {near}（“{quote}”，“{document}”，{location}）？如果这不是你要引用的句子，请带 cited: true 重新读取该段落。",
  "agents.propose.citationNotFound":
    "未添加：这条引文在该段落中未逐字找到。请从下方段落原样复制引文并更新笔记：",
  "agents.propose.citationNotFoundFile": "未添加：这条引文在该文件中未逐字找到。",
  "agents.propose.citationNotFoundShort": "未添加：这条引文在该段落中未逐字找到。",
  "agents.propose.citationSentenceOutOfRange":
    "未添加：第 {index} 句超出范围，“{document}”的该段落共 {count} 句（编号 1–{count}）。请带 cited: true 重新读取该段落以获取正确的句子引用标识。",
  "agents.propose.citationSentenceOutOfRangeLocated":
    "未添加：第 {index} 句超出范围，“{document}”（{location}）的该段落共 {count} 句（编号 1–{count}）。请带 cited: true 重新读取该段落以获取正确的句子引用标识。",
  "agents.propose.citationSentenceOutOfRangeOne":
    "未添加：第 {index} 句超出范围，“{document}”的该段落只有 1 句。请带 cited: true 重新读取该段落以获取正确的句子引用标识。",
  "agents.propose.citationSentenceOutOfRangeOneLocated":
    "未添加：第 {index} 句超出范围，“{document}”（{location}）的该段落只有 1 句。请带 cited: true 重新读取该段落以获取正确的句子引用标识。",
  "agents.propose.citationTooManyFiles":
    "未添加：单次调用最多核对 {max} 处文件引文，请分批补充其余引用。",
  "agents.propose.citationUnknownFilesPath":
    "未添加：请用纯 Markdown 直接引用文档原文；引用来自核对。",
  "agents.propose.citationUnknownHandle":
    "未添加：该句引用标识无效或已过期，请带 cited: true 重新读取该段落。",
  "agents.propose.citationUnknownPassage":
    "未添加：共享给此智能体的文件夹中没有段落“{passageId}”。请原样填写 search 或 read_passages 返回的 passageId。",
  "agents.propose.citationUnknownToken":
    "未添加：找不到这条引用标识，它可能不是本次生成的，或不在共享的文件夹中。请带 cited: true 读取该段落并使用句子引用标识，或调用 cite。",
  "agents.propose.doneApplied":
    "修改已写入笔记。如果没有其他要求，用一句话说明写了或改了什么以及位置，并写出笔记标题或称“这篇笔记”。",
  "agents.propose.doneUnchanged":
    "笔记内容未发生变化：发送的文字与笔记现有内容一致。请不要告知用户已作修改。",
  "agents.propose.doneWaiting":
    "修改已在笔记中等待用户确认。如果没有其他要求，用一句话说明写了或改了什么以及位置，写出笔记标题或称“这篇笔记”，并说明正在等待确认。",
  "agents.propose.elsewhere.agent":
    "你读取这篇笔记后，另一个 AI 修改了其他部分；如需用到，请重新读取。",
  "agents.propose.elsewhere.user": "你读取这篇笔记后，用户修改了其他部分；如需用到，请重新读取。",
  "agents.propose.keptTyping":
    "你上一次修改从这篇笔记删去的一段又回来了：用户当时正在其中输入。不要告诉用户它已删除。",
  "agents.propose.checklist":
    "{name} 是列表中的一项，而列表只能整个改成待办清单：在一次调用中把其中每一项都写成 - [ ] 或 - [x]，或者各项都不带方框。",
  "agents.propose.emptyTab":
    "{name} 中有一个空的标签页：请在它的 ```tab 块之后写上其中的内容，让用户能看到并决定是否接受。",
  "agents.propose.figureHandle":
    "{name} 中的 {handle} 不是这个段落或这张表格里的计算得出的数字，或者出现了两次：每个 [figure:n] 只保留一次，留在 read_mind 给出的位置；要去掉这个数字，就不写这个 [figure:n]。",
  "agents.propose.figureShown":
    "{name} 中的 {handle} 显示的数值与它所指的计算得出的数字不符：请按 read_mind 给出的样子写成 {kept}；要去掉这个数字，就不写它。",
  "agents.propose.figureWords":
    "{name} 中的 {figure} 是计算得出的数字：请把它的 {handle} 留在 read_mind 给出的位置；要去掉它，就两者都不写。写成文字后，它就不再是计算得出的数字。",
  "agents.propose.firstWaiting": "首批段落已在等待确认。请等用户处理后再建议添加。",
  "agents.propose.formula":
    "{name} 中有引用位于两个美元符号之间，会被当作公式：把它写在美元符号之外。",
  "agents.propose.handle":
    "{name} 中的 {handle} 不是本次调用保留的引用或脚注：每个引用和脚注的标记只保留一次，不需要时直接省去即可。",
  "agents.propose.handleDuplicate":
    "{name} 中的 {handle} 出现了两次：每个引用和脚注的标记只保留一次，不需要时直接省去即可。",
  "agents.propose.heldMostText":
    "它在笔记里等用户确认：这会改写用户自己写的大部分内容，由用户选择应用或放弃。",
  "agents.propose.heldMostTextWithEarlier":
    "它和你在本次请求中先前的修改一起在笔记里等用户确认：这些修改合起来会改写用户自己写的大部分内容，由用户选择应用或放弃。",
  "agents.propose.hint":
    "它新建的笔记和对笔记的修改都会立即出现。对演示文稿的修改要等你确认。IncarnaMind 只读取它指明或提交的文件；你回到提交的文件时，会再读一次那个文件。",
  "agents.propose.label": "允许它在这些文件夹中新建和修改笔记",
  "agents.propose.label.all": "允许它新建和修改笔记",
  "agents.propose.list":
    "列出 1 到 {max} 处修改。其余的请在下一次 propose_changes 调用中发送，基于这次返回的 version。",
  "agents.propose.lost":
    "{name} 中有引用放在了公式或链接地址这类无法保留引用的地方：把它写在所引用的文字之后。",
  "agents.propose.meetingKeepUser.one":
    "未写入任何内容：{name} 不属于此前的会议笔记（是用户自己的内容，或由其他请求写的），整理会议笔记时不能删除或替换。请保留 {name} 原样，只修改或替换此前的会议笔记（没有这类标记的段落），或新增内容。",
  "agents.propose.meetingKeepUser.other":
    "未写入任何内容：{names} 不属于此前的会议笔记（是用户自己的内容，或由其他请求写的），整理会议笔记时不能删除或替换。请保留这些段落原样，只修改或替换此前的会议笔记（没有这类标记的段落），或新增内容。",
  "agents.propose.meetingKeepUserTable":
    "未写入任何内容：对 {names} 的修改会连带删除或覆盖表格 {table} 中用户自己的内容（在被替换的行、列或单元格里），整理会议笔记时不能删除这些内容。请保留用户写的部分：只修改 AI 写的单元格本身的文字，或新增行，然后重新发送。",
  "agents.propose.misnamed": "{name} 的文字没有说清替换哪一段，因此没有写入任何修改。",
  "agents.propose.missingNumber":
    "{name} 的文字漏掉了[缺少数字]，它表示一个未能计算的数字，因此没有写入任何修改。请按原样保留[缺少数字]。",
  "agents.propose.movedUnknown":
    "{after} 之后的段落名称已随刚才的修改变动：请先读取此处（from: {from}，to: {to}）。",
  "agents.propose.movedUnknown.start":
    "从 {startFrom} 起的段落名称已随刚才的修改变动：请先读取此处（from: {from}，to: {to}）。",
  "agents.propose.name":
    "“{name}”不是段落名称。用 ¶3 指 read_mind 列出的段落，用 ¶3+ 在其后添加，用 ¶end+ 添加在末尾，或用 ¶+ 在上一处修改之后添加。",
  "agents.propose.name.last":
    "“{name}”不是段落名称。用 ¶3 指 read_mind 列出的段落，用 ¶3+ 在其后添加（这篇笔记的最后一段是 {last}），用 ¶end+ 添加在末尾，或用 ¶+ 在上一处修改之后添加。",
  "agents.propose.namesFromTo": "{from} 至 {to}",
  "agents.propose.namesJoin": "、",
  "agents.propose.replyFallbackChanged":
    "写入期间笔记内容已变动，无法直接放入笔记。你可以从这里复制进去：",
  "agents.propose.replyFallbackOther": "无法直接放入笔记。你可以从这里复制进去：",
  "agents.propose.replyFallbackTooLong": "内容过长，无法直接放入笔记。你可以从这里复制进去：",
  "agents.propose.previousWritingNotPlaced":
    "上一段写入的内容未能放入笔记：{reason}本次 {tool} 调用没有执行，如仍需要请重新调用。",
  "agents.propose.previousWritingTimedOut":
    "上一段写入的内容未能及时放入笔记，已保留在回复中供用户复制，请勿重新写入。本次 {tool} 调用没有执行，如仍需要请重新调用。",
  "agents.propose.previousWritingTimedOutNoTool":
    "上一段写入的内容未能及时放入笔记，已保留在回复中供用户复制，请勿重新写入。",
  "agents.propose.namesMore": "另外 {count} 个段落",
  "agents.propose.removedShown.one":
    "{names} 已从笔记中删除。在你回复结束前，read_mind 仍会以原名称给出它；不要告诉用户这一点。",
  "agents.propose.removedShown.other":
    "{names} 已从笔记中删除。在你回复结束前，read_mind 仍会以原名称给出它们；不要告诉用户这一点。",
  "agents.propose.namesNoRecord":
    "IncarnaMind 没有记录你在这篇笔记中读取过的段落名称：请先带 named: true 调用 read_mind 读取这篇笔记。",
  "agents.propose.namesNoRecordFrom":
    "IncarnaMind 没有记录你在这篇笔记中读取过的段落名称：请先带 named: true 调用 read_mind 读取此处（from: {from}，to: {to}）。",
  "agents.propose.noParagraphs": "笔记中没有 {name}：这篇笔记没有可命名的段落。请用 ¶0+ 写入。",
  "agents.propose.leftOut":
    "用户没有把 {name} 给 AI 看，所以这里不能改它，请让它留在原处。用户若想改，可以在该段的菜单里打开“{command}”，或选中文字再提问。",
  "agents.propose.outOfRange": "笔记中没有 {name}：段落为 ¶1 到 ¶{count}。",
  "agents.propose.outOfRange.titleOnly":
    "笔记中没有 {name}：¶0 是标题（最后一段），还没有正文段落。请用 ¶0+ 写在标题之后。",
  "agents.propose.outOfRange.titled": "笔记中没有 {name}：¶0 是标题，段落为 ¶1 到 ¶{count}。",
  "agents.propose.outlineLeft.both":
    "已列出 {shown}/{total} 个标题与表格：如需查看其余部分，请带 named: true 和 from/to 调用 read_mind。",
  "agents.propose.outlineLeft.headings":
    "已列出 {shown}/{total} 个标题：如需查看其余部分，请带 named: true 和 from/to 调用 read_mind。",
  "agents.propose.outlineLeft.tables":
    "已列出 {shown}/{total} 个表格：如需查看其余部分，请带 named: true 和 from/to 调用 read_mind。",
  "agents.propose.droppedOutsideSelection":
    "它在笔记里等用户确认，并且删掉了用户没有选中的文字：“{quote}”。如果用户没有要求删掉这些内容，请重新发送完整的 {paragraph}，把这些文字保留在内。",
  "agents.propose.droppedOutsideSelection.one":
    "它在笔记里等用户确认，并且删掉了用户没有选中的文字：“{quote}”（另有 1 句）。如果用户没有要求删掉这些内容，请重新发送完整的 {paragraph}，把这些文字保留在内。",
  "agents.propose.droppedOutsideSelection.other":
    "它在笔记里等用户确认，并且删掉了用户没有选中的文字：“{quote}”（另有 {count} 句）。如果用户没有要求删掉这些内容，请重新发送完整的 {paragraph}，把这些文字保留在内。",
  "agents.propose.droppedSentence":
    "这次修改从 {paragraph} 删掉了“{quote}”这句话。如果用户没有要求删掉，请立即用 propose_changes 逐字放回；如果用户要求了，请告知用户这句话已删除。",
  "agents.propose.droppedSentence.one":
    "这次修改从 {paragraph} 删掉了“{quote}”这句话（另有 1 句）。如果用户没有要求删掉，请立即用 propose_changes 逐字放回；如果用户要求了，请告知用户这些句子已删除。",
  "agents.propose.droppedSentence.other":
    "这次修改从 {paragraph} 删掉了“{quote}”这句话（另有 {count} 句）。如果用户没有要求删掉，请立即用 propose_changes 逐字放回；如果用户要求了，请告知用户这些句子已删除。",
  "agents.propose.revisesWaiting": "它替换了所选的那条建议，和原来一样，等待用户确认。",
  "agents.propose.outsideSelection":
    "它在笔记里等用户确认：改动超出了用户选中的文字。只改这些文字的修改单独调用一次，就会直接生效。",
  "agents.propose.ownOutsideSelection":
    "{paragraph} 已有你在本次请求中对用户选中文字的修改，请求结束后写入笔记。超出这些文字的修改要等用户确认，不能替换它：只改选中的文字，单独调用一次。",
  "agents.propose.placedAfterAccepted": "已添加在已接受的上一处修改之后（{after} 之后）。",
  "agents.propose.placedAfterAccepted.top": "已添加在开头（接在已接受的上一处修改之后）。",
  "agents.propose.placedAfterAcceptedWaiting":
    "已安排在已接受的上一处修改之后（{after} 之后）等待确认。",
  "agents.propose.placedAfterAcceptedWaiting.top":
    "已安排在开头（接在已接受的上一处修改之后）等待确认。",
  "agents.propose.placedAtEnd": "因上一次操作为读取这篇笔记，已添加在末尾（{last} 之后）。",
  "agents.propose.placedAtEnd.empty": "因上一次操作为读取这篇空笔记，已添加在末尾。",
  "agents.propose.placedAtEndWaiting":
    "因上一次操作为读取这篇笔记，已安排在末尾（{last} 之后）等待确认。",
  "agents.propose.placedAtEndWaiting.empty": "因上一次操作为读取这篇空笔记，已安排在末尾等待确认。",
  "agents.propose.removeChoice": "remove 必须是 true 或 false。",
  "agents.propose.removeOnly": "要删除 {name}，只给出 remove，不要给出文字。",
  "agents.propose.table":
    "{name} 的文字中有几行像表格行，却组不成表格：发送带表头行、下方有 | --- | 行的表格，或在表格的某个单元格之后只发送这些行。",
  "agents.propose.tableAlign":
    "{name} 中只有表格的对齐方式与 read_mind 给出的不同，而 propose_changes 不修改对齐方式：对齐方式由用户在表格中设置。请像 read_mind 给出的那样，在每个标题下写 ---。",
  "agents.propose.tableAndText":
    "{name} 在表格中：只发送一张表格即可在原处替换它，其他文字请在表格之后另作一处修改。",
  "agents.propose.tableFigureHandle":
    "{name} 中的 {handle} 不是这张表格或这个单元格里的计算得出的数字，或者出现了两次：每个 [figure:n] 只保留一次，按 read_mind 给出的样子留在它的单元格里；要去掉这个数字，就不写这个 [figure:n]。要把它移到另一个单元格，请把整张表格发给表格的名称。",
  "agents.propose.tableGone":
    "{name} 在你删掉的表格、行或列里，已经不在了：改这张表格前，请用 named 重新读取这篇笔记。",
  "agents.propose.tableHandle":
    "{name} 中的 {handle} 不是这张表格或这个单元格里的脚注或引用，或者出现了两次：每个脚注和引用的标记只保留一次，按 read_mind 给出的样子留在它的单元格里。要把它移到另一个单元格，请把整张表格发给表格的名称。",
  "agents.propose.tableHeading":
    "{name} 在表格的表头行中，表格会保留这一行：按名称修改其中单元格的文字，或把整张表格连同应有的表头行发给表格的名称。",
  "agents.propose.tableLarge":
    "{name} 所在的表格一次改动的行太多，无法分辨对应关系：请按名称修改行或单元格，或在某个单元格之后发送新行。",
  "agents.propose.tableMerged":
    "{name} 所在的表格有合并的单元格，行和列保持不变：按名称修改单元格中的文字。",
  "agents.propose.tableParagraphs":
    "{names} 是同一个单元格中的几个段落：发送这个单元格时，在每段文字前保留 read_mind 给出的段落名称，或按名称逐段修改。",
  "agents.propose.tableRowTwice":
    "{name} 是表格某一行中的单元格，发给它的行会替换这一行，但其中一行是表格里已有的行：只发送替换这一行的行，或把整张表格发给表格的名称。",
  "agents.propose.tableTakenOut": "已删除表格 {name}，共 {rows}。",
  "agents.propose.tableTakenOutWaits": "用户应用这次修改后，表格 {name} 会被删除，共 {rows}。",
  "agents.propose.tableTwice":
    "{name} 与这次调用中的另一处修改改动了同一张表格：把整张表格发送一次，发给表格的名称。",
  "agents.propose.tableWidth":
    "{name} 中有一行是 {sent} 个单元格，而表格有 {expected} 列：每行都发送 {expected} 个单元格，空单元格写作 | |。",
  "agents.propose.tableWords":
    "{name} 是一张 {rows}的表格，不是表格的文字会取代整张表格。要把文字加在表格前面，发送到 {before}；要修改表格，把整张表格发送给 {name}；要删除表格，对 {name} 只给出 remove。",
  "agents.propose.tableWordsWithTable":
    "{name} 是一张 {rows}的表格，不是表格的文字会取代整张表格。要把文字加在表格前面，把文字连同其后的整张表格一起发送给 {name}；要修改表格，把整张表格发送给 {name}；要删除表格，对 {name} 只给出 remove。",
  "agents.propose.text": "给出 {name} 的文字。",
  "agents.propose.updateCitationEmpty":
    "更新引用时不能删去原句或将其留空。请只改写这一句，使其与新版本一致。",
  "agents.propose.updateCitationNeedNewCite":
    "改写后的句子必须引用文档的新版本，并替换原有的旧引用。请带 cited: true 读取或搜索新版本，把它的 [:…] 标记放在这一句中。",
  "agents.propose.updateCitationOtherNote":
    "这次更新只能修改点击了引用的那篇笔记，不要改动其他笔记。",
  "agents.propose.updateCitationOutside":
    "这次修改改动了被引用句子之外的文字或格式。请保持笔记中其他段落、句子和引用不变，只改写被引用的这一句。",
  "agents.propose.updateCitationTargetGone":
    "点击“更新这句话”后，用户修改或删除了被引用的句子，这次改写未应用。请用 read_mind（named: true）重新读取笔记或告知用户。",
  "agents.propose.updateCitationUnchanged":
    "被引用句子的文字没有变化。请按新版本改写这句话的文字，而不要只替换引用。",
  "agents.propose.textTooLong":
    "本次调用的文字超过 {max} 个字符。单次最多发送 {max} 个字符，其余内容请带上返回的 version，再调用一次 propose_changes。",
  "agents.propose.twice": "{name} 写了两次：每个段落只修改一次。",
  "agents.propose.typedTag":
    "{name} 的文字漏掉了用户在这一段输入的 <removed> 标记，会删掉用户的文字，因此没有写入任何修改。请按原样保留每个标记。",
  "agents.propose.unchanged": "笔记内容未发生变化：发送的文字与笔记现有内容一致。",
  "agents.propose.unchecked":
    "笔记中有 {count} 句现在没有核对结果：结束前用 check_mind_yourself 核对，它只给出这些句子。",
  "agents.propose.unchecked.one":
    "笔记中有 1 句现在没有核对结果：结束前用 check_mind_yourself 核对，它只给出这一句。",
  "agents.propose.keptMoved":
    "{handle} 属于它所在的那一句话。请把它留在那句话的文字里，再重新发送修改。",
  "agents.propose.stayedInPlace.one": "仍留在笔记中（{items}）：只有用户才能删除。",
  "agents.propose.stayedInPlace.other": "仍留在笔记中（{items}）：只有用户才能删除。",
  "agents.propose.formattingStayed": "原有的格式保持不变，因为改写文字中没有包含格式标记。",
  "agents.propose.unplaced":
    "无法写入这些修改：其中有 IncarnaMind 没有添加的引用、脚注或计算结果。引用时只用 IncarnaMind 给出的 [:…] 或 [cite:…]。",
  "agents.propose.unreadName":
    "你还没有读取过这一版中的 {names}：请先读取此处（from: {from}，to: {to}）。",
  "agents.propose.version":
    "给出带 named: true 的 read_mind 或上一次 propose_changes 返回的 version。只有首次向空笔记添加内容（¶0+）时可以省略 version。",
  "agents.propose.versionNotEmpty":
    "这篇笔记不是空的，必须给出 version。请先带 named: true 调用 read_mind，再传入返回的 version。",
  "agents.propose.visualAdded":
    "{name} 的改写只能是文字：图片、图表或标签页要单独成段。请用 {name}+ 添加。",
  "agents.propose.visualKept": "{name} 保持原样。{line}",
  "agents.propose.windowGone":
    "它在笔记里等用户确认：用户提出请求的窗口已经关闭或重新加载，由用户在笔记里接受或拒绝这些修订。",
  "agents.propose.windowGoneWithEarlier":
    "它和你在本次请求中先前的修改一起在笔记里等用户确认：用户提出请求的窗口已经关闭或重新加载，由用户在笔记里接受或拒绝这些修订。",
  "agents.propose.wroteWaiting": "等待用户确认（{names}）",
} satisfies Record<keyof typeof english, string>;
