import type { messages as english } from "../../en/agents/ask";

export const messages = {
  "agents.ask.action": "交给{agent}",
  "agents.ask.continue": "在已打开的对话中继续",
  "agents.ask.continueCopied": "已复制。请打开{agent}，粘贴到你刚才的对话里。",
  "agents.ask.continueCopiedDefaultTemplate":
    "已复制。请打开{agent}，粘贴到你刚才的对话里。无法使用所选模板，笔记将按默认格式整理。",
  "agents.ask.continued": "已复制，并已切到{agent}：粘贴到你刚才的对话里即可。",
  "agents.ask.continuedDefaultTemplate":
    "已复制，并已切到{agent}：粘贴到你刚才的对话里即可。无法使用所选模板，笔记将按默认格式整理。",
  "agents.ask.copied": "已复制，粘贴到{agent}中即可。",
  "agents.ask.copiedDefaultTemplate":
    "已复制，粘贴到{agent}中即可。无法使用所选模板，笔记将按默认格式整理。",
  "agents.ask.copiedPartialFix":
    "已复制 {total} 句里的前 {sent} 句。粘贴到{agent}中发送，接受修订或保留原句后，再请求处理其余句子。",
  "agents.ask.copiedPartialCorrections":
    "已复制 {total} 句里的前 {sent} 句，粘贴到{agent}中即可。“复制更正”可以一次复制全部。",
  "agents.ask.corrections": "请{agent}给出更正",
  "agents.ask.deckEdit.currentText": "当前文字：{text}",
  "agents.ask.deckEdit.deck": "演示文稿：{name}（documentId：{id}）",
  "agents.ask.deckEdit.request": "要求：{instruction}",
  "agents.ask.deckEdit.rule":
    "请先调用 read_deck，再调用 propose_deck_changes 只修改需要改动的地方。不要重新制作整份演示文稿。",
  "agents.ask.deckEdit.target": "目标：{target}",
  "agents.ask.deckEdit.targetNamed": "第 {slide} 张幻灯片，“{shape}”（shapeId：{shapeId}）",
  "agents.ask.deckEdit.targetShape": "第 {slide} 张幻灯片，shapeId {shapeId}",
  "agents.ask.deckEdit.targetSlide": "第 {slide} 张幻灯片",
  "agents.ask.fixAll": "交给{agent}修改这 {count} 句",
  "agents.ask.fixAll.items": "交给{agent}修改这 {count} 处",
  "agents.ask.fixAllCommand": "让你的 AI 修改所有标出的句子",
  "agents.ask.fixCommand": "让你的 AI 修改这句话",
  "agents.ask.inNote.fix":
    "我笔记里的这句话{verdict}。请根据我的文档改正它，删去文档里没有的内容，其他内容不要改动：\n\n{sentence}{quote}",
  "agents.ask.inNote.fixAll":
    "我笔记里有 {count} 句需要留意。请根据我的文档逐句改正，删去文档里没有的内容，其他内容不要改动：\n\n{sentences}",
  "agents.ask.inNote.quote": "\n\n我的文档写的是：{quote}",
  "agents.ask.inNote.updateCitation":
    "我笔记里这句话引用的文档已更新。请只修改这句话，使它与新版{document}一致，改用新版本的引用，保留原句的标点，不要删去这句话，其他内容不要改动：\n\n{sentence}\n\n新版本写的是：{quote}",
  "agents.ask.inNote.updateCitation.noQuote":
    "我笔记里这句话引用的文档已更新。请查看新版{document}，只修改这句话，使它与新版本一致，改用新版本的引用，保留原句的标点，不要删去这句话，其他内容不要改动：\n\n{sentence}",
  "agents.ask.inNote.updateCitation.files":
    "我笔记里这句话引用的文档已更新。请在本对话的文件中阅读新版{document}（{file}），只用平实的话改写这句话，使它与新版本一致，保留原句的标点，不要删去这句话，其他内容不要改动：\n\n{sentence}",
  "agents.ask.line.check": "对照我在 IncarnaMind 中的文档，核对笔记{title}。",
  "agents.ask.line.checkFile": "对照我在 IncarnaMind 中的文档，核对文件{title}。",
  "agents.ask.line.deckEdit":
    "在 IncarnaMind 里的演示文稿 {title}（第 {slide} 张幻灯片）：{instruction}",
  "agents.ask.line.fix": "把 IncarnaMind 在笔记{title}里标出来的那句改好。",
  "agents.ask.line.fixAll": "把 IncarnaMind 在笔记{title}里标出来的 {count} 句改好。",
  "agents.ask.line.fixFile": "把 IncarnaMind 在文件{title}里标出来的地方改好。",
  "agents.ask.line.fixFileAll": "把 IncarnaMind 在文件{title}里标出来的 {count} 处改好。",
  "agents.ask.line.fixMyFile":
    "把 IncarnaMind 在文件{title}里标出来的那句改好，在这里告诉我改后的句子。",
  "agents.ask.line.fixMyFileAll":
    "把 IncarnaMind 在文件{title}里标出来的 {count} 句改好，在这里告诉我改后的句子。",
  "agents.ask.line.meeting": "先读取我留在 IncarnaMind 里的请求，再按要求整理会议笔记{title}。",
  "agents.ask.line.note": "关于我在 IncarnaMind 中的笔记{title}：",
  "agents.ask.line.question": "关于我在 IncarnaMind 中的笔记{title}：\n\n{question}",
  "agents.ask.line.questionAlone": "请根据我在 IncarnaMind 中的文档回答：\n\n{question}",
  "agents.ask.line.questionDocument": "关于我在 IncarnaMind 中的文档{document}：\n\n{question}",
  "agents.ask.line.questionNoteDocument":
    "关于我在 IncarnaMind 中的笔记{title}和文档{document}：\n\n{question}",
  "agents.ask.line.questionScope": "请根据我在 IncarnaMind 中搜索范围内的文档回答：\n\n{question}",
  "agents.ask.line.selection.ask": "关于我在 IncarnaMind 中的文档{document}里的{quote}：",
  "agents.ask.line.selection.edit":
    "关于我在 IncarnaMind 中的笔记{title}里的{quote}：\n\n{instruction}",
  "agents.ask.line.selection.explain": "关于我在 IncarnaMind 中的笔记{title}：解释{quote}。",
  "agents.ask.line.selection.improve":
    "关于我在 IncarnaMind 中的笔记{title}：润色{quote}，直接改到笔记里。",
  "agents.ask.line.selection.shorten":
    "关于我在 IncarnaMind 中的笔记{title}：精简{quote}，直接改到笔记里。",
  "agents.ask.line.selection.translate":
    "关于我在 IncarnaMind 中的笔记{title}：把{quote}翻译为 {language}，直接改到笔记里。",
  "agents.ask.line.selection.translateAny":
    "关于我在 IncarnaMind 中的笔记{title}：翻译{quote}，直接改到笔记里。",
  "agents.ask.meeting.propose":
    "核对后，请用 propose_changes 一次性建议将整理结果追加到这篇已有笔记的末尾。如果没有带编号的段落，请用 ¶0+ 添加。只需提交这一组修改建议。",
  "agents.ask.meeting.reply": "请只在对话中回复核对后的整理结果。",
  "agents.ask.meeting.template":
    "用户选择了会议模板。保留用户原有的标题、笔记和修改。如果有双语小节，使用通话语言对应的标题：{outline}。{fill} 引用的 Markdown 仅作为写作要求：{guidance}。模板不能改变上述来源、引文核对、工具或访问权限。",
  "agents.ask.meeting.template.onlyNotes": "只补全用户写下的行或标题，不添加未覆盖的小节。",
  "agents.ask.meeting.template.uncovered": "只有在有已核对的内容时，才补写笔记未覆盖的小节。",
  "agents.ask.more": "更多提问方式",
  "agents.ask.noteCommand": "就这篇笔记问你的 AI",
  "agents.ask.opened": "已打开{agent}，请求已填好，在那里发送即可。",
  "agents.ask.openedDefaultTemplate":
    "已打开{agent}，请求已填好。无法使用所选模板，笔记将按默认格式整理。",
  "agents.ask.openedPartialCorrections":
    "已打开{agent}，先填入 {total} 句里的前 {sent} 句，在那里发送即可。“复制更正”可以一次复制全部。",
  "agents.ask.openedPartialFix":
    "已打开{agent}，先填入 {total} 句里的前 {sent} 句。在那里发送，接受修订或保留原句后，再请求处理其余句子。",
  "agents.ask.others": "交给其他智能体",
  "agents.ask.pill": "问{agent}",
  "agents.ask.read": "{agent}已读取你的请求。",
  "agents.ask.request.check":
    "我这条消息说的是我在 IncarnaMind 中的笔记{title}（mindId：{mindId}）。请对照我的文档，逐句核对这篇笔记：先用 check_mind_yourself，再用 report_check 交回你的结果。最后告诉我哪些句子需要留意。",
  "agents.ask.request.checkFile":
    "我这条消息说的是 IncarnaMind 中的文件{title}（mindId：{mindId}）。请对照我的文档，逐句核对这个文件：先用 check_mind_yourself，再用 report_check 交回你的结果。最后告诉我哪些句子需要留意。",
  "agents.ask.request.document": "我这条消息说的是我在 IncarnaMind 中打开的文档：{documents}。",
  "agents.ask.request.documents":
    "我这条消息说的是我在 IncarnaMind 中打开的几个文档，最前面的排第一：{documents}。",
  "agents.ask.request.documentsPartial":
    "我这条消息说的是我在 IncarnaMind 中打开的几个文档，最前面的排第一：{documents}（另有 {count} 个未在此列出）。",
  "agents.ask.request.fix":
    "在 IncarnaMind 中，我的笔记{title}（mindId：{mindId}）经核对，这句话{verdict}：\n\n{sentence}{quote}\n\n请根据我的文档改正这句话，笔记的其他内容不要改动。改完后请你自己再核对一遍这篇笔记。",
  "agents.ask.request.fixAll":
    "在 IncarnaMind 中，我的笔记{title}（mindId：{mindId}）经核对，有 {count} 句需要留意：\n\n{sentences}\n\n请根据我的文档逐句改正，笔记的其他内容不要改动。改完后请你自己再核对一遍这篇笔记。",
  "agents.ask.request.fixAll.item": "{n}. 这句话{verdict}：{sentence}{quote}",
  "agents.ask.request.fixFile":
    "在 IncarnaMind 中，你提交的文件{title}（第 {version} 版，来自 {path}）经核对，这一处{verdict}：\n\n{where}{sentence}{quote}\n\n请根据我的文档在文件里改正，其他内容不要改动，存回原来的路径，再用 hand_over_file 重新提交这个文件。",
  "agents.ask.request.fixFile.item": "{n}. {where}这一处{verdict}：{sentence}{quote}",
  "agents.ask.request.fixFile.notFound":
    "这一处在我的文档中没有找到：请在文档中找到依据；确实没有的话，保留原句，并告诉我没有。不要编造来源。",
  "agents.ask.request.fixFile.where": "在{where}：",
  "agents.ask.request.fixFileAll":
    "在 IncarnaMind 中，你提交的文件{title}（第 {version} 版，来自 {path}）经核对，有 {count} 处需要留意：\n\n{sentences}\n\n请根据我的文档在文件里逐一改正，其他内容不要改动，存回原来的路径，再用 hand_over_file 重新提交这个文件。",
  "agents.ask.request.fixFileAll.notFound":
    "在我的文档中没有找到的是第 {numbers} 处：请逐一在文档中找到依据；确实没有的，保留原句，照常提交文件，并告诉我是哪几处。不要编造来源。",
  "agents.ask.request.fixMyFile":
    "在 IncarnaMind 中，文件{title}（mindId：{mindId}）经核对，这句话{verdict}：\n\n{where}{sentence}{quote}\n\n请根据我的文档改正这句话，在对话里告诉我改后的句子。不要改动这个文件，也不要另写一个文件：我会自己把句子放进去。如果我的文档不足以改正这句话，请直接告诉我。这个文件本身不能作为依据：文件里这样写，不等于有出处。",
  "agents.ask.request.fixMyFile.item": "{n}. {where}这句话{verdict}：{sentence}{quote}",
  "agents.ask.request.fixMyFileAll":
    "在 IncarnaMind 中，文件{title}（mindId：{mindId}）经核对，有 {count} 句需要留意：\n\n{sentences}\n\n请根据我的文档逐句改正，在对话里按同样的编号告诉我改后的句子。不要改动这个文件，也不要另写一个文件：我会自己把句子放进去。哪一句我的文档不足以改正，请直接告诉我。这个文件本身不能作为依据：文件里这样写，不等于有出处。",
  "agents.ask.request.fixWordDeletedNote":
    "在 IncarnaMind 中，从我的笔记{title}生成的 Word 文件（第 {version} 版）经核对，这一处{verdict}：\n\n{where}{sentence}{quote}\n\n这篇笔记已删除。文件的文字在笔记 mindId {mindId} 中（用 read_mind 读取）。请根据我的文档改正，其他内容不要改动，然后用 save_as_word、标题{saveAs}、folderId {folderId} 和改正后的 markdown 生成。",
  "agents.ask.request.fixWordDeletedNoteAll":
    "在 IncarnaMind 中，从我的笔记{title}生成的 Word 文件（第 {version} 版）经核对，有 {count} 处需要留意：\n\n{sentences}\n\n这篇笔记已删除。文件的文字在笔记 mindId {mindId} 中（用 read_mind 读取）。请根据我的文档逐一改正，其他内容不要改动，然后用 save_as_word、标题{saveAs}、folderId {folderId} 和改正后的 markdown 生成。",
  "agents.ask.request.fixWordNote":
    "在 IncarnaMind 中，从我的笔记{title}生成的 Word 文件（第 {version} 版）经核对，这一处{verdict}：\n\n{where}{sentence}{quote}\n\n请根据我的文档，用 propose_changes 在这篇笔记（mindId：{mindId}）里改正，其他内容不要改动，然后用 save_as_word 和这个 mindId 重新生成 Word 文件{folder}。如果 propose_changes 说需要等我应用，请先告诉我，暂不重新生成。",
  "agents.ask.request.fixWordNoteAll":
    "在 IncarnaMind 中，从我的笔记{title}生成的 Word 文件（第 {version} 版）经核对，有 {count} 处需要留意：\n\n{sentences}\n\n请根据我的文档，用 propose_changes 在这篇笔记（mindId：{mindId}）里逐一改正，其他内容不要改动，然后用 save_as_word 和这个 mindId 重新生成 Word 文件{folder}。如果 propose_changes 说需要等我应用，请先告诉我，暂不重新生成。",
  "agents.ask.request.fixWordText":
    "在 IncarnaMind 中，你用自己写的文字生成的 Word 文件{title}（第 {version} 版）经核对，这一处{verdict}：\n\n{where}{sentence}{quote}\n\n它的文字在笔记 mindId {mindId} 中（用 read_mind 读取）。请根据我的文档改正，其他内容不要改动，然后用 save_as_word、标题{title}、folderId {folderId} 和改正后的 markdown 重新生成。",
  "agents.ask.request.fixWordTextAll":
    "在 IncarnaMind 中，你用自己写的文字生成的 Word 文件{title}（第 {version} 版）经核对，有 {count} 处需要留意：\n\n{sentences}\n\n它的文字在笔记 mindId {mindId} 中（用 read_mind 读取）。请根据我的文档逐一改正，其他内容不要改动，然后用 save_as_word、标题{title}、folderId {folderId} 和改正后的 markdown 重新生成。",
  "agents.ask.request.item": "{name}（{idName}：{id}）",
  "agents.ask.request.meeting":
    "请在 IncarnaMind 中读取我的会议笔记{title}（mindId：{mindId}）和转写稿（documentId：{transcriptId}），整理决定和待办事项。会议提到了负责人或截止日期，就一起列出。提议、计划、意愿和条件按原话表述，不要写成既定决定或已完成事实，也不要编造未提及的姓名、货币或单位。每条内容都引用它所依据的全部转写行（决定或共识同时引用所定内容与同意的话，不要只引一句同意）。在对话中起草，把草稿全文直接传给 check_citations。补上遗漏的引用，修正结果不是 found 的引用。只保留核实过的引文能支持的内容。保留我写的笔记。{action}",
  "agents.ask.request.note":
    "我这条消息说的是我在 IncarnaMind 中的笔记{title}（mindId：{mindId}）。",
  "agents.ask.request.noteFile":
    "我这条消息说的是你提交给 IncarnaMind 的文件{title}（第 {version} 版，来自 {path}）。",
  "agents.ask.request.quote":
    "\n\n我的文档写的是：{quote}\n请把这句话改成这段引文所说的内容，不要多写：不要加入引文里没有的数字、名称或说法。",
  "agents.ask.request.scope": "只在 IncarnaMind 的以下文件夹和文档范围内查找：{items}。",
  "agents.ask.request.scopeCountOnly.document":
    "只在 IncarnaMind 中选定的这篇文档范围内查找（{how}）。",
  "agents.ask.request.scopeCountOnly.folder":
    "只在 IncarnaMind 中选定的这个文件夹范围内查找（{how}）。",
  "agents.ask.request.scopeCountOnly.other":
    "只在 IncarnaMind 中选定的 {count} 个文件夹和文档范围内查找（{how}）。",
  "agents.ask.request.scopeForRequest":
    "本次请求只在 IncarnaMind 的以下文件夹和文档范围内查找：{items}。",
  "agents.ask.request.scopeForRequestCountOnly.document":
    "本次请求只在 IncarnaMind 中选定的这篇文档范围内查找（{how}）。",
  "agents.ask.request.scopeForRequestCountOnly.folder":
    "本次请求只在 IncarnaMind 中选定的这个文件夹范围内查找（{how}）。",
  "agents.ask.request.scopeForRequestCountOnly.other":
    "本次请求只在 IncarnaMind 中选定的 {count} 个文件夹和文档范围内查找（{how}）。",
  "agents.ask.request.scopeForRequestPartial":
    "本次请求只在 IncarnaMind 的以下文件夹和文档范围内查找：{items}（另有 {count} 项未在此列出；{how}）。",
  "agents.ask.request.scopePartial":
    "只在 IncarnaMind 的以下文件夹和文档范围内查找：{items}（另有 {count} 项未在此列出；{how}）。",
  "agents.ask.request.selection":
    "我这条消息说的是我在 IncarnaMind 中的笔记{title}（mindId：{mindId}）。{task}\n\n下面是我在笔记里选中的文字，每段一行：\n\n{selection}",
  "agents.ask.request.selection.where": "（{where}）",
  "agents.ask.request.selectionDocument":
    "我这条消息说的是我在 IncarnaMind 中选中的这段文字{where}。请回答我的消息里关于这段文字的问题，依据它所在的文档，需要时也参考我的其他文档。\n\n{selection}",
  "agents.ask.request.wordDeletedNote":
    "我这条消息说的是在 IncarnaMind 中从我的笔记{title}生成的 Word 文件（第 {version} 版）。这篇笔记已删除，文件的文字在笔记 mindId {mindId} 中。",
  "agents.ask.request.wordFolder": "，保存时带上 folderId {folderId}",
  "agents.ask.request.wordNote":
    "我这条消息说的是在 IncarnaMind 中从我的笔记{title}生成的 Word 文件（第 {version} 版，mindId：{mindId}）。",
  "agents.ask.request.wordText":
    "我这条消息说的是你用自己写的文字生成、保存在 IncarnaMind 中的 Word 文件{title}（第 {version} 版）；它的文字在笔记 mindId {mindId} 中。",
  "agents.ask.selection.edit":
    "请按我的消息处理这段文字。{how}如果我的消息是在问这段文字，就在对话中回答，笔记不要改动。",
  "agents.ask.selection.explain": "请在对话中给我解释这段文字，需要时参考我的文档。笔记不要改动。",
  "agents.ask.selection.improve": "请润色这段文字，让它更清楚、更好读，意思不变。{how}",
  "agents.ask.selection.propose":
    "如果要求修改，除非另有要求，只改这段文字：先用 read_mind（named）读取笔记，再对包含这段文字的每个段落调用 propose_changes，段落其余部分一字不改。",
  "agents.ask.selection.reply": "你不能修改这篇笔记，请把改好的文字写在对话中，我自己粘贴。",
  "agents.ask.selection.shorten": "请精简这段文字，保留原意。{how}",
  "agents.ask.selection.translate": "请把这段文字翻译为 {language}。{how}",
  "agents.ask.selection.translateAny":
    "请把这段文字翻译为我在消息里说的语言；如果我没说，先问我翻译为哪种语言。{how}",
  "agents.ask.selection.waiting.added": "这些文字是一段尚待确认的新增段落，尚未出现在笔记正文中。",
  "agents.ask.selection.waiting.addedPart":
    "所选内容中有一部分是尚待确认的新增段落，尚未出现在笔记正文中。",
  "agents.ask.selection.waiting.removed": "这些文字位于一段建议删除、尚待确认的段落中。",
  "agents.ask.selection.waiting.removedPart": "所选内容中有一部分位于建议删除、尚待确认的段落中。",
  "agents.ask.selection.waiting.rewritten":
    "这是一处我尚未确认的建议，也是我在笔记里看到的内容：该段现在写的是“{now}”。读取笔记时拿到的仍是它要替换的原话：“{before}”。请针对我看到的内容作答，不要按被替换的原话回答。",
  "agents.ask.selection.waiting.rewrittenAndAdded":
    "所选内容中有一部分是我尚未确认的建议（包含尚未出现在笔记正文中的新增段落），也是我在笔记里看到的内容：改写后的部分现在写的是“{now}”。读取笔记时拿到的仍是它要替换的原话：“{before}”。请针对我看到的内容作答，不要按被替换的原话回答。",
  "agents.ask.selection.waiting.rewrittenPart":
    "所选内容中有一部分是我尚未确认的建议，也是我在笔记里看到的内容：那部分现在写的是“{now}”。读取笔记时拿到的仍是它要替换的原话：“{before}”。请针对我看到的内容作答，不要按被替换的原话回答。",
  "agents.ask.verdict.contradicted": "与我的文档矛盾",
  "agents.ask.verdict.doesnt-add-up": "的合计与各行相加的结果对不上",
  "agents.ask.verdict.not-found": "在我的文档中找不到",
  "agents.ask.verdict.overstated": "有夸大",
  "agents.ask.verdict.partly-supported": "只有部分依据",
  "agents.ask.verdict.record-cite": "有一处记录引用需要留意",
  "agents.ask.verdict.units-may-differ": "的单位可能与我的文档不同",
  "agents.ask.verdict.unsupported": "没有依据",
  "agents.ask.waiting": "等{agent}读取你的请求。",
} satisfies Record<keyof typeof english, string>;
