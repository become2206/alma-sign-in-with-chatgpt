# Sign in with ChatGPT for Alma

[English](README.md) · [Alma](https://alma.now) · [Sign in with ChatGPT 官方文档](https://developers.openai.com/siwc/token-sharing-open-source)

通过 **Sign in with ChatGPT** 将你的 ChatGPT 账号连接到 Alma。在账号符合接入条件且你明确授权的情况下，直接在 Alma 中使用可用的 OpenAI 模型，无需配置 API Key。

> [!NOTE]
> 本项目为独立开发的社区插件，当前版本为 0.1.0。认证和请求处理模块已通过本地自动化测试；实际 Alma 桌面端登录与完整对话流程仍需验证。连接真实账号前，请确认宿主兼容性与接入资格。

## 功能特性

- **Sign in with ChatGPT**：使用浏览器完成 OAuth 2.0 授权，支持动态客户端注册、PKCE、state 和 nonce 校验。
- **无需 API Key**：由用户授权使用符合条件的 ChatGPT 计划额度。
- **动态模型发现**：根据当前账号获取可用模型及服务端提供的上下文、推理等级等元数据。
- **流式响应**：处理 Responses API 的实时 SSE 事件，检测意外中断，并兼容非流式调用方。
- **多账号管理**：独立保存每个账号的注册信息和凭据，由用户主动选择账号。
- **安全凭据管理**：校验 ID Token 签名、使用 Alma Secret Storage、自动刷新令牌，退出时尝试撤销远程会话。

## 使用要求

- 支持 Provider API 和完整 OAuth 回调 URL 的 Alma 桌面端。
- 符合 [ChatGPT 计划额度接入条件](https://developers.openai.com/siwc/token-sharing-open-source) 的账号，并同意所需授权。
- 从源码构建需要 Node.js 22 或以上版本和 npm。

实际模型、推理等级与使用额度取决于账号、工作区、授权范围和服务端权限。本插件不会增加额外额度或解锁无权使用的模型。

## 安装

本仓库提供源码，目前尚未上架 Alma 插件市场。

```bash
git clone https://github.com/become2206/alma-sign-in-with-chatgpt.git
cd alma-sign-in-with-chatgpt
npm install
npm run build
```

构建完成后，`build/` 包含插件的 `manifest.json`、`main.js` 和 `lib/` 编译模块。开发调试时，将整个目录内容复制到 Alma 插件目录下新建的 `sign-in-with-chatgpt` 文件夹。

| 系统 | 默认插件目录 |
| --- | --- |
| macOS | `~/Library/Application Support/Alma/plugins/` |
| Windows | `%APPDATA%/Alma/plugins/` |
| Linux | `~/.config/Alma/plugins/` |

然后在 **Settings → Plugins** 刷新插件列表，或重启 Alma。路径参考 [Alma 插件文档](https://github.com/yetone/alma-plugins#installation)，实际加载与打包兼容性仍需桌面端验证。

## 使用方法

### 登录 ChatGPT

1. 打开 Alma 的 **Settings → Providers**。
2. 选择 **Sign in with ChatGPT**，点击 **Connect**。
3. 在浏览器中登录 ChatGPT 账号。
4. 阅读账号身份及 ChatGPT 计划额度权限，根据需要同意授权。
5. 浏览器完成本地 OAuth 回调后返回 Alma。

插件校验授权回调及账号身份后才保存凭据，无需手动复制 API Key 或 Token。

### 选择模型

授权后，在 Provider 设置中获取模型列表，再从 Alma 的模型选择器中使用当前账号可用的模型。推理等级等能力以服务端返回的信息为准，不固定写死模型名单。

### 账号和额度管理

在 Provider 设置中主动选择账号、重新授权或退出登录。使用额度及应用授权可以在 [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage) 管理。

## 技术实现

| 项目 | 说明 |
| --- | --- |
| Provider ID | `sign-in-with-chatgpt` |
| 认证协议 | OAuth 2.0 + PKCE (S256) |
| 客户端注册 | 账号独立的动态 OAuth Client ID |
| OAuth 回调 | `http://127.0.0.1:1455/auth/callback` |
| 身份验证 | OIDC ID Token + JWKS (RS256) |
| 模型发现 | `GET https://api.openai.com/v1/models` |
| 推理接口 | `POST https://api.openai.com/v1/responses` |
| 请求模式 | `store: false`、`stream: true` |
| 凭据存储 | Alma Secret Storage |

宿主须在打开浏览器前启动本地回调监听，并将完整回调 URL 返回插件，其中包含 state、授权码和首次注册的 client_id。仅返回授权码无法安全完成此流程。

### 权限说明

| 权限 | 用途 |
| --- | --- |
| `network:fetch` | OAuth 及模型请求 |
| `network:localhost` | 本地 OAuth 回调 |
| `network:domain:auth.openai.com` | 认证、刷新和撤销 |
| `network:domain:api.openai.com` | 模型发现和推理 |
| `providers:manage` | 注册 Alma Provider |
| `notifications` | 登录和额度提示 |

## 常见问题

| 问题 | 处理方法 |
| --- | --- |
| 登录未完成 | 检查 Alma 是否支持完整回调、浏览器是否完成授权以及端口 1455 是否可用。 |
| 模型列表为空 | 检查账号授权状态并重新获取模型列表。 |
| 授权失效 | 重新连接对应账号；临时网络故障不需要删除账号。 |
| HTTP 429 | 查看 ChatGPT 额度并等待相应限制恢复。 |
| 远程退出未确认 | 在 ChatGPT 设置中主动断开应用。 |

## 开发与测试

```bash
npm install
npm test
```

测试覆盖签名校验、OAuth 回调、Token 刷新、账号隔离、SSE 解析和 Provider 注册，使用模拟服务，不需要真实账号。

## 隐私及使用说明

凭据保存在 Alma 本地运行时的受保护存储中，请勿在 Issue 或日志中公开 Token、ID Token 或 OAuth 回调 URL。本插件请求的授权不包含读取 ChatGPT 历史对话的权限。

请仅使用本人合法授权的账号，遵守使用额度限制及 [OpenAI 使用条款](https://openai.com/policies/terms-of-use/)。官方直接使用 ChatGPT 计划额度的流程适用于符合条件的开源及本地托管应用；收费或远程托管应用应遵循相应的官方接入流程。

本项目是独立社区项目，不代表 OpenAI 或 Alma 官方，也未获得其官方背书。

## 参考资料

- [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)
- [注册与登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [账号与会话](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Alma 插件文档](https://github.com/yetone/alma-plugins)

感谢 Alma 社区提供的插件生态。
