import type { messages as english } from "../../en/agents/ownCheck";

export const messages = {
  "agents.ownCheck.checkRestWith": "让 {agent} 核对其余内容",
  "agents.ownCheck.checkWith": "让 {agent} 核对",
  "agents.ownCheck.marksStay": "{why}已核对的内容保留结果。",
  "agents.ownCheck.openSettings": "打开设置",
  "agents.ownCheck.problem.org-plan-off":
    "你所在的组织已在 {agent} 中停用 Claude 订阅。可在 {agent} 中改用 API 密钥，或联系管理员。",
  "agents.ownCheck.problem.access": "{agent} 已无法读取这篇笔记，核对已停止。",
  "agents.ownCheck.problem.access.item": "{agent} 已无法读取这份内容，核对已停止。",
  "agents.ownCheck.problem.bad-config":
    "{agent} 无法启动：OPENCODE_CONFIG_CONTENT 不是有效的 JSON。修正后再试一次。",
  "agents.ownCheck.problem.beyond-reach":
    "这篇笔记要核对的文档超出了 {agent} 的可读范围。请在“设置”中检查它的文件夹权限。",
  "agents.ownCheck.problem.beyond-reach.item":
    "这份内容要核对的文档超出了 {agent} 的可读范围。请在“设置”中检查它的文件夹权限。",
  "agents.ownCheck.problem.billing": "{agent} 已停止：它登录的账号无法计费。检查账单后再试。",
  "agents.ownCheck.problem.changed": "核对期间笔记已改动，{agent} 已停止。再试一次。",
  "agents.ownCheck.problem.changed.item": "核对期间内容已改动，{agent} 已停止。再试一次。",
  "agents.ownCheck.problem.check-unsupported":
    "这个版本的 {agent} 不能在这里运行后台核对。请改在这篇笔记的对话里让它核对。",
  "agents.ownCheck.problem.check-unsupported.item":
    "这个版本的 {agent} 不能在这里运行后台核对。请改在 {agent} 中让它核对。",
  "agents.ownCheck.problem.compaction": "核对已停止：{agent} 压缩对话十分钟仍未完成。再试一次。",
  "agents.ownCheck.problem.disk-full": "磁盘已满，核对已停止。请腾出空间，然后再试一次。",
  "agents.ownCheck.problem.evidence-unkept":
    "IncarnaMind 未能保留部分句子的依据。其余标记保持不变。",
  "agents.ownCheck.problem.evidence-unkept.many":
    "IncarnaMind 未能保留 {count} 句的依据。其余标记保持不变。",
  "agents.ownCheck.problem.evidence-unkept.one":
    "IncarnaMind 未能保留 1 句的依据。其余标记保持不变。",
  "agents.ownCheck.problem.failed": "{agent} 未完成就停止了。再试一次。",
  "agents.ownCheck.problem.git-bash": "Claude Code 需要先安装 Git for Windows。安装后再试一次。",
  "agents.ownCheck.problem.isolation":
    "你所在组织设置的钩子或插件让 {agent} 无法在这里运行。改为在 {agent} 中提问。",
  "agents.ownCheck.problem.isolation.sealed":
    "{agent} 尝试执行这次核对以外的操作，已停止。请改在这篇笔记的对话里让它核对。",
  "agents.ownCheck.problem.isolation.sealed.item":
    "{agent} 尝试执行这次核对以外的操作，已停止。请改在 {agent} 中让它核对。",
  "agents.ownCheck.problem.local-mode": "{agent} 已停止：已开启“所有内容都留在这台电脑上”。",
  "agents.ownCheck.problem.managed-settings":
    "这台电脑上的设置使 {agent} 只能用于笔记对话。请改在这篇笔记的对话里让它核对。",
  "agents.ownCheck.problem.managed-settings.item":
    "这台电脑上的设置不允许 {agent} 运行后台核对。请改在 {agent} 中让它核对。",
  "agents.ownCheck.problem.settings-unreadable":
    "无法读取 {agent} 的设置，核对没有开始。再试一次。",
  "agents.ownCheck.problem.settings-invalid":
    "{agent} 无法用当前的设置启动。在 {agent} 中修正后再试一次。",
  "agents.ownCheck.problem.missing":
    "这台电脑上没有安装 {agent}。安装它，或在“设置 › AI”中改用另一个 AI。",
  "agents.ownCheck.problem.newer-version":
    "较新版本的 IncarnaMind 修改过这篇笔记。更新后即可编辑。",
  "agents.ownCheck.problem.newer-version.item":
    "较新版本的 IncarnaMind 修改过这份内容。更新后即可编辑。",
  "agents.ownCheck.problem.no-answer": "{agent} 在这台电脑上没有响应，核对没有开始。再试一次。",
  "agents.ownCheck.problem.no-new-results":
    "{agent} 已有 15 分钟没有给出新结果，核对已停止。再试一次。",
  "agents.ownCheck.problem.no-marks":
    "{agent} 已结束，但没有标记这篇笔记。再试一次，或在 {agent} 中提问。",
  "agents.ownCheck.problem.no-marks.item":
    "{agent} 已结束，但没有做任何标记。再试一次，或在 {agent} 中提问。",
  "agents.ownCheck.problem.offline":
    "{agent} 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络。",
  "agents.ownCheck.problem.safety":
    "{agent} 的安全规则不允许它核对这段文字。可以换一个 AI 来核对。",
  "agents.ownCheck.problem.certificate":
    "你所在的网络会检查加密连接，而 {agent} 不接受它的证书。请联系 IT 部门。",
  "agents.ownCheck.problem.outside":
    "{agent} 要执行这次核对以外的操作，已停止。在 {agent} 中打开这次核对。",
  "agents.ownCheck.problem.partly-checked": "部分核对未能完成。其余标记保持不变。再试一次。",
  "agents.ownCheck.problem.partly-checked.many":
    "有 {count} 句未能核对。其余标记保持不变。再试一次。",
  "agents.ownCheck.problem.partly-checked.one": "有 1 句未能核对。其余标记保持不变。再试一次。",
  "agents.ownCheck.problem.plan-limit":
    "{agent} 已停止：你的 Claude 订阅或 API 密钥已达用量上限。稍后再试。",
  "agents.ownCheck.problem.plan-limit.plan": "你的 {plan} 订阅已达用量上限。",
  "agents.ownCheck.problem.plan-limit.other":
    "{agent} 已停止：你的 {agent} 订阅或 API 密钥已达用量上限。稍后再试。",
  "agents.ownCheck.quiet": "{agent} 一分钟没有回应",
  "agents.ownCheck.unreached": "{agent} 暂时无法连接它的 AI 服务，正在重试…",
  "agents.ownCheck.resetsAt": "{why}重置时间：{time}。",
  "agents.ownCheck.resetsOn": "{why}重置时间：{time}。",
  "agents.ownCheck.said": "{agent} 说：{words}",
  "agents.ownCheck.problem.reading": "文档仍在读取中，请过一分钟再点“核对”。",
  "agents.ownCheck.problem.refused": "这次核对已停止，因为同一份报告无法接受。再试一次。",
  "agents.ownCheck.problem.service": "{agent} 未完成就停止了。在 {agent} 中检查登录状态和用量。",
  "agents.ownCheck.problem.service.apiKey":
    "{agent} 未完成就停止了。可以在这篇笔记的对话里让它核对，或再试一次。",
  "agents.ownCheck.problem.service.apiKey.item":
    "{agent} 未完成就停止了。可以在 {agent} 中让它核对，或再试一次。",
  "agents.ownCheck.problem.signed-out": "{agent} 尚未在这台电脑上登录。",
  "agents.ownCheck.problem.signed-out.apiKey":
    "{agent} 在这里没有可用于后台核对的 API 密钥。请改在这篇笔记的对话里让它核对。",
  "agents.ownCheck.problem.signed-out.apiKey.item":
    "{agent} 在这里没有可用于后台核对的 API 密钥。请改在 {agent} 中让它核对。",
  "agents.ownCheck.problem.signed-out.other":
    "{agent} 尚未在这台电脑上登录。先登录 {agent}，再点“重新核对”。",
  "agents.ownCheck.problem.stalled": "{agent} 没有回应了，核对已停止。再试一次。",
  "agents.ownCheck.problem.taken-back": "{agent} 已停止：已在“设置 › 隐私”中关闭后台运行。",
  "agents.ownCheck.problem.timeout": "{agent} 超过 15 分钟仍未完成，核对已停止。再试一次。",
  "agents.ownCheck.problem.too-much":
    "{agent} 写出的内容超过了 IncarnaMind 为一次核对保留的上限，核对已停止。再试一次。",
  "agents.ownCheck.problem.too-old":
    "{agent} {found} 版本过旧：请更新到 {lowest} 或更高版本，再点“核对”。",
  "agents.ownCheck.problem.tools-unavailable":
    "{agent} 无法连接 IncarnaMind 的工具，没有开始核对。再试一次。",
  "agents.ownCheck.problem.unavailable": "无法连上你的 AI 来核对。在“设置”中连接后再试。",
  "agents.ownCheck.problem.unreachable": "暂时无法连接 {agent}。",
  "agents.ownCheck.problem.unreadable": "{agent} 未完成就停止了。在 {agent} 中打开这次核对。",
} satisfies Record<keyof typeof english, string>;
