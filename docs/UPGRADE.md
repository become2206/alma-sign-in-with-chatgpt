# Alma OpenAI Codex Auth 升级包（源码 / 升级脚本 / 测试）

基准：`yetone/alma-plugins`，`plugins/openai-codex-auth` v1.10.0，插件最近变更提交 `ab0127dcd082cfc53532cec59e3c627ea9b00091`（2026-09-28）。脚本按真实 Git blob SHA-1 和源码定位点校验，不在不匹配版本上强制应用。此包不是 Alma 官方发行版。

## 选择升级路径

| 阶段 | 内容 | 状态 |
|---|---|---|
| 1.10.1 | OAuth state、请求地址限制、Token 生命周期、并发刷新、账号隔离、限额提示、移除 Gravatar fallback | 基于上游源码定位的升级脚本；需完整仓库和 Alma 联调 |
| 1.11.0 | 包含 1.10.1；账户级模型目录、TTL/single-flight、SSE 模块、HTTP 恢复模块、能力元数据校验、文档更新 | 同上；新增模块通过严格类型检查和模拟测试 |
| 2.0.0-beta.1 | 独立官方 Sign in with ChatGPT 认证/provider 候选实现 | 源码与模拟测试通过；等待宿主完整回调、接入资格及真实账号联调 |

## 1. 获取上游并应用 1.11.0（推荐）

解压本包，在其目录执行以下命令（macOS/Linux，Windows 可用 Git Bash 或将 `python3` 改为 `py -3`）：

```bash
git clone https://github.com/yetone/alma-plugins.git
cd alma-plugins
git switch -c local/codex-auth-upgrade
cd ..
python3 apply_upgrade.py alma-plugins --stage 1.11.0 --check
python3 apply_upgrade.py alma-plugins --stage 1.11.0
git -C alma-plugins diff --stat
git -C alma-plugins diff --check
git -C alma-plugins status --short
```

`--check` 验证并生成修改计划但不写文件；第二条命令才修改本地源码和 registry 版本。脚本不会提交、推送或发布。若 SHA 不匹配，请在**新的干净分支**尝试上述基准提交，先确认该提交和 registry 版本符合预期；不要关闭校验。两个旧版阶段都以原始 1.10.0 为输入，`1.11.0` 已包含 `1.10.1` 的变更，不要在已经应用 1.10.1 的工作树上重复执行；用独立工作树查看两个阶段的差异。修改前请备份重要文件，回滚使用自己的干净分支或工作树。

仅需安全修复：将两条 Python 命令中的版本替换为 `1.10.1`。先完成 Alma 实际构建及登录、模型发现、对话、工具调用、流式和图片回归测试，再进行安装或分发。

**兼容性门槛**：旧版 OAuth 登录现在要求宿主返回回调的 `state` 或可信 `callbackUrl`。如果目前 Alma 只返回 `code`，新登录会失败，需先升级宿主。不要通过取消 state 校验来兼容。旧版仍使用上游已有的非公开 Codex 接口和标识，不能保证长期服务兼容性，不新增规避权限的逻辑。取消原有自动额度切换，改为显式选择账号和官方额度管理入口。

## 2. 官方 V2 候选实现

`v2/` 是独立源码目录，不覆盖现有 `openai-codex-auth` 的凭据或 provider ID。使用 `openai-chatgpt-official`，要求用户重新进行官方授权。不要把旧 Codex access/refresh token 当成官方 OAuth 凭据。

在打包发布前，Alma 宿主需要支持 `v2/main.ts` 中定义的回调契约：

- 浏览器打开之前，在 `127.0.0.1` 启动回调监听，固定 `/auth/callback` 路径；端口冲突须能明确失败或重新生成正确授权请求。
- 返回实际完整回调 URL（包括 `state`、`code`、首次登记的 `client_id` 或 OAuth error），只允许预期的 loopback URI。宿主不得记录完整授权 URL、授权码和 ID Token。
- 确认 provider 的 `setActiveAccount`、`reauthenticate`、`getSDKConfig` 和账户 UI 契约；公开 `packages/plugin-api` 的类型声明与旧插件实际使用的运行时接口并不完全匹配。
- 在 Alma 的受保护 secret storage 中保存每个登记的凭据；部署为单一运行时或实现跨进程刷新锁。当前实现只保证单进程内单次刷新和顺序写入。
- 在设置及限额错误界面提供 https://chatgpt.com/settings/usage 。如远程 revoke 未确认，提示用户前往设置断开应用。
- 验证 Alma 项目是否满足官方面向开源/本地个人应用的接入条件。收费或远程托管应用须走相应批准流程。

V2 只使用官方 `/v1/models`、`/v1/responses` 和官方认证端点，按模型目录过滤可显示的模型，使用独立 client ID、PKCE、state、nonce 和 JWKS RS256 签名校验；不继承旧的 Codex 图像私有接口、Fast 模式强制映射、旧模型后缀或自动额度切换。Responses 参数和工具能力、真实 token 返回格式、JWKS 实际算法、完整 Alma UI 及 SDK 兼容性需实际联调；若服务端使用不同签名算法，需基于官方 OIDC 元数据增加受支持算法，而不能跳过签名检查。V2 暂不等价于旧插件所有功能，不建议直接替换生产插件。

## 3. 验证新增代码

环境：Node.js 22、TypeScript 5.8.3、Python 3.9+。有全局 `tsc` 时可直接执行：

```bash
tsc -p tsconfig.json
node --test tests/upgrade.test.cjs
python3 tests/test_patcher.py
```

没有 TypeScript 时可先执行 `npm install`，然后 `npm test`。本包不附带真实账号信息、真实访问令牌或安装签名。`test-results.txt` 是此次执行的模拟测试结果。测试仅涵盖新增模块及升级脚本通用逻辑，并非已安装 Alma 的端到端测试。

## 4. 发布前核对清单

1. 在真实上游 checkout 执行两个阶段的 `--check`，应用后检查 `git diff --check`、构建与类型检查。
2. 以真实 Alma 插件宿主验证 OAuth 回调状态、用户授权、重新登录、取消、退出、并发请求、账号选择。
3. 验证模型目录、工具调用、多轮对话、结构化输出、取消、SSE 中断和限额提示；旧版另测试图像功能。
4. V2 使用有资格的测试账号完成首次注册、拒绝计划权限、再次授权、刷新、撤销和使用额度 UI 验证。
5. 验证没有凭据出现在日志和外部地址；对任何未通过的真实集成测试保持 beta 状态。

## 5. 参考资料及未完成事项

- 上游：https://github.com/yetone/alma-plugins/tree/main/plugins/openai-codex-auth
- 官方认证：https://developers.openai.com/siwc/token-sharing-open-source/sign-in
- 官方会话：https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions
- 官方模型及推理：https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference

本次容器无法解析 github.com，`git clone` 失败；通过 GitHub 连接器读取并核对上游源代码与大部分精确修改位置。完整上游源码未被复制到本地容器，不能声称已应用或编译原仓库。没有上游写操作，也没有实际用户登录。包中的新增模块经本地 TypeScript 编译及模拟测试，升级脚本仍需在真实仓库执行并验证；V2 明确为实验性候选而非生产发布版。现有旧版请求转换逻辑、私有 API 图像适配仍保留较多代码，并非彻底重写。未完成跨进程锁、全部模型/图片能力回归和真实 host 集成测试。
