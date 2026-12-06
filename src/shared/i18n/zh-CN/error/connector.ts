import type { messages as english } from "../../en/error/connector";

export const messages = {
  "error.connector.authChoice": "请选择用 API 密钥或 OAuth 应用连接。",
  "error.connector.changeKeyInstead": "请更换这个连接器的密钥。",
  "error.connector.clientIdInvalid": "客户端 ID 无效。",
  "error.connector.clientIdMissing": "输入客户端 ID。",
  "error.connector.clientSecretInvalid": "客户端密钥无效。",
  "error.connector.commandInvalid": "命令无效。",
  "error.connector.commandMissing": "输入启动连接器的命令。",
  "error.connector.envNameInvalid": "“{name}”不是有效的环境变量名。",
  "error.connector.envValueInvalid": "{name} 的值无效。",
  "error.connector.headersInvalid": "请求头名称不能重复，值不能换行。",
  "error.connector.jsonInvalid": "JSON 格式不正确。请检查配置后重试。",
  "error.connector.keyChangeCancelled": "连接器在保存密钥前已停止。请重试。",
  "error.connector.localMode": "连接器已暂停：已开启“所有内容都留在这台电脑上”。",
  "error.connector.nameEmpty": "连接器名称不能为空。",
  "error.connector.nameTaken": "已有名为“{name}”的连接器。",
  "error.connector.nameTooLong": "连接器名称不能超过 {max} 个字符。",
  "error.connector.noServers": "未找到 MCP 服务器：需要一个“mcpServers”对象。",
  "error.connector.notFound": "这个连接器不存在。",

  "error.connector.notInDirectory": "目录里没有这个连接器。",
  "error.connector.off": "先开启这个连接器。",
  "error.connector.urlCredentials": "URL 中不要包含用户名和密码：登录在浏览器中完成。",
  "error.connector.urlInsecure":
    "远程连接器的 URL 必须以 https:// 开头（仅本机服务器可用 http://）。",
  "error.connector.urlInvalid": "“{url}”不是有效的 URL。",
  "error.connector.urlMissing": "输入服务器 URL。",
  "error.connector.urlTooLong": "URL 太长。",
} satisfies Record<keyof typeof english, string>;
