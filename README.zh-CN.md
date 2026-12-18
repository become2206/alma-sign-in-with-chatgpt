# Sign in with ChatGPT for Alma

[English](README.md) · **简体中文** · [Alma](https://alma.now) · [OpenAI 接入指南](https://developers.openai.com/siwc/token-sharing-open-source)

在 Alma 里使用 ChatGPT 账号支持的模型，无需配置 API Key。这款独立的社区插件会在浏览器中打开 OpenAI 登录页，获取当前账号的模型列表，并通过公开的 Responses API 发送请求。授权后，对话会消耗你的 ChatGPT 计划额度。

| 插件 ID | 构建版本 | 实测桌面环境 |
| --- | --- | --- |
| `sign-in-with-chatgpt` | `0.1.0+cache.2` | macOS arm64，Alma 0.4.2798 |

## 安装前准备

- 在同一台设备上使用 **Alma 0.4.2768 或更高版本**和外部浏览器。插件需要 IPv4 回环访问、WebCrypto 和 Alma Secret Storage。
- 从源码构建需要 **Node.js 22 或更高版本**、npm 和 Git。
- 账号和工作区需符合 [ChatGPT 计划额度使用条件](https://developers.openai.com/siwc/token-sharing-open-source)。可用模型和额度取决于订阅计划、工作区策略及授权范围。插件独立注册 OAuth 客户端，可与 OpenAI Codex Auth 插件并存。

> [!IMPORTANT]
> **从 0.1.0 升级时**，请先将旧插件目录备份到 Alma 插件目录之外。新版激活时会把有效的旧账号记录迁移到 Alma Secret Storage 中的一条 v2 记录。原版 0.1.0 无法读取新格式，单独还原旧插件文件无法回退会话数据。

## 构建与安装

```sh
git clone https://github.com/become2206/alma-sign-in-with-chatgpt.git
cd alma-sign-in-with-chatgpt
npm ci
npm run build
```

1. 在 Alma 中打开 **设置 → Plugins → 打开文件夹**。实测 Mac 上的目录是 `~/.config/alma/plugins/`。也可以向正在运行的本地 Alma 服务请求 `GET /api/plugins-path`，查看返回的 `globalPath`。
2. 在该目录下新建 `sign-in-with-chatgpt` 文件夹，将 **`build/` 下的全部内容**复制进去。确保插件目录下直接放置清单和入口文件。
3. 重启 Alma，让客户端重新加载编译后的 CommonJS 模块。在 **设置 → Plugins** 中确认 **Sign in with ChatGPT** 已启用，并检查插件权限。

```text
sign-in-with-chatgpt/
├── manifest.json
├── main.js
└── lib/
    ├── auth.js
    ├── loopback.js
    ├── prefix.js
    ├── request.js
    ├── streaming.js
    └── transport.js
```

如需复现缓存修复版的独立模块目录，构建后运行 `python3 package.py`，将生成的 `releasev2/` 目录内容作为完整插件安装。此布局通过 `runtime-v2/main.js` 加载模块，避免热加载时复用旧模块。打包前请确保目标目录尚不存在。

## 登录并发送第一条消息

1. 在 **设置 → 提供商** 中选择 **Sign in with ChatGPT**，点击 **连接**。如果出现登录提示框，点击 **打开登录页**。
2. 确认登录页域名为 `auth.openai.com`，应用名称为 **Alma**。选择账号和工作区，核对申请的权限，按需同意使用 ChatGPT 计划额度。
3. 在五分钟内完成授权。浏览器提示已收到回调后，返回 Alma 确认状态为 **已连接**。整个过程无需向 Alma 粘贴回调地址或令牌。
4. 在提供商设置中点击 **获取**，然后**打开目标模型的开关**。回到聊天窗口，从 **Sign in with ChatGPT** 下选中该模型并发送一条短消息。只有启用后，模型才会出现在聊天窗口的选择器里。

再次登录同一账号时，请按提示选择已保存的注册记录。不同注册记录分别保存凭据。切换账号会取消使用原账号发出的请求。退出时，插件会尝试撤销远程会话，清除本地令牌并保留注册记录，方便下次登录。可在 [ChatGPT 设置](https://chatgpt.com/settings/usage) 中查看用量。

## 工作原理

- **动态注册与回调。** Alma 0.4.2768 的 `ui.startOAuthFlow()` 返回 `code` 和 `state`，但会丢失[首次注册](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)必需的 `client_id`。插件先在 `127.0.0.1` 绑定可用端口，再打开一次性本地入口。浏览器完成授权后返回 `http://127.0.0.1:<port>/auth/callback`。回调页使用固定标题，并从当前浏览器地址中移除查询参数。
- **身份与会话。** 每次授权使用 PKCE S256，并重新生成 state 和 nonce。插件使用 OpenAI 公布的密钥验证 ID Token 的 RS256 签名，核对签发方、受众、时间声明、nonce 和用户身份，并检查实际授予的权限。插件按注册记录分别[刷新凭据](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)，同一会话的并发刷新会串行处理。
- **模型与对话。** 插件通过 `GET /v1/models` 获取模型标识，再把所需的对话上下文发往 `api.openai.com` 的 `POST /v1/responses`。请求使用 `store: false` 和 `stream: true`，插件检查 `response.completed`，并可为非流式调用方组装 JSON 响应。详见[模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)及[预览版限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)。

### 提示缓存与用量保护

当 Alma 提供会话键时，插件按账号、模型和会话生成独立标识，同时写入 `session-id` 请求头和 `prompt_cache_key`。历史按原样延伸时，插件保留已加载工具的位置，追加新工具。工具被撤销或定义发生变化时，插件按当前授权重新构建工具列表。

本地 `AlmaCache` 日志记录每步输入量、缓存读取量和前缀比较结果。日志中的 `echo=same` 表示服务端返回的键一致，实际命中量看 `cached`。首次请求、历史压缩和前缀变化可能降低命中率。

若连续两步各输入至少 64,000 token，且各步的缓存比例均低于 10%，插件会在同一轮的下一次连续工具回传前返回本地 HTTP 400（`local_cache_guard`）。已执行的工具操作仍然有效。请核对结果后再发送新消息。

### 权限说明

| 权限 | 用途 |
| --- | --- |
| `network:fetch` | 向 OpenAI 发送 HTTPS 请求 |
| `network:localhost` | 在本机接收浏览器回调 |
| `network:domain:auth.openai.com` | 授权、换码、刷新令牌、验证身份和撤销会话 |
| `network:domain:api.openai.com` | 获取模型列表和发送推理请求 |
| `providers:manage` | 在 Alma 中注册提供商 |
| `notifications` | 显示登录、额度及撤销提示 |
| `system:openExternal` | 在外部浏览器中打开一次性本地入口 |

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 找不到插件 | 确认 `manifest.json` 直接位于 `sign-in-with-chatgpt/` 下，然后重启 Alma。 |
| 链接失效或登录停滞 | 在同一设备上重新连接。关闭浏览器后，上一次授权可能仍会持续到五分钟超时。 |
| 已连接，聊天窗口里却没有模型 | 检查计划额度授权，重新获取模型列表，再打开目标模型的开关。 |
| 提示重新登录 | 选择该账号已保存的注册记录。临时网络故障无需删除账号。 |
| HTTP 429 | 查看当前额度并等待限制解除。 |
| 无法确认远程撤销 | 前往 ChatGPT 设置，手动断开该应用。 |

## 验证范围

执行 `npm ci` 后运行 `npm test`。命令会重新构建插件并运行 **55 项测试**，使用本机 HTTP 监听、临时生成的签名密钥和模拟服务。自动化测试无需 ChatGPT 账号，也不会消耗计划额度。

Alma 0.4.2768 桌面端实测覆盖浏览器登录、模型获取、流式和非流式文本对话、多轮上下文以及重启后的会话恢复。最终版回调页的地址清理使用模拟回调在浏览器中单独验证。令牌轮换、远程撤销和多账号隔离使用模拟数据测试。其他桌面平台和各模型的具体能力仍需分别验证。

## 隐私说明

插件会把推理所需的对话上下文发送给 OpenAI。此次授权不包含读取已有 ChatGPT 聊天记录的权限。请勿在 Issue、截图或日志中公开授权链接、回调地址、Cookie、令牌或认证请求头。

这是独立社区项目，未获 OpenAI 或 Alma 官方背书。请遵守 [OpenAI 使用条款](https://openai.com/policies/terms-of-use/)。如需将集成用于收费或远程托管应用，请先核对[官方接入条件](https://developers.openai.com/siwc/token-sharing-open-source)。另见 [Alma 插件仓库](https://github.com/yetone/alma-plugins)。
