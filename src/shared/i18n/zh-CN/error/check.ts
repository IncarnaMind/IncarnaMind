import type { messages as english } from "../../en/error/check";

export const messages = {
  "error.check.claimTooLong": "这条说法太长，无法核对：最多 {max} 个字符。",
  "error.check.decisionAccountMissing": "填写 {provider} 的账户信息后才能用它核对。",
  "error.check.decisionKeyMissing": "添加你的 {provider} 密钥后才能用它核对。",
  "error.check.decisionLocal": "决策模型无法读取你的句子：已开启“所有内容都留在这台电脑上”。",
  "error.check.decisionModel": "核对暂时还不能使用这个决策模型。",
  "error.check.declined": "你已拒绝向这个模型的服务发送这条说法，因此没有发送任何内容。",
  "error.check.failed": "无法完成核对，请稍后重新核对。",
  "error.check.item": "请选择要核对的笔记、文件、页面或回复。",
  "error.check.localMode": "未核对：已开启“所有内容都留在这台电脑上”。",
  "error.check.notFound": "这次核对已不存在。请重新核对这个文件。",
  "error.check.partChanged": "这段文字已改动。请重新核对这句话。",
  "error.check.partChecking": "正在核对这句话。请等待核对完成。",
} satisfies Record<keyof typeof english, string>;
