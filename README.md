# Alma — Sign in with ChatGPT

**v2.0.0-beta.1 · Experimental, unofficial community integration**

A candidate Alma provider using the documented **Sign in with ChatGPT** OAuth flow for eligible local applications and ChatGPT plan usage, rather than reusing Codex CLI identity or private Codex inference endpoints.

## Status

- OAuth 2.0 authorization code + PKCE, state, nonce and signed ID-token validation.
- Dedicated app registration, account-scoped sessions, secret storage and token refresh.
- Official models and Responses API adapters, SSE streaming and stateless requests.
- No API key required when an eligible user grants the documented plan-usage scopes.
- No automatic account switching to evade usage limits.

**Beta:** this is independent community code, not an OpenAI or Alma official release, endorsement, or approval. Real-account authorization and the Alma host integration remain unverified. The host must return the complete loopback callback URL, including the issued client ID and state. Eligibility and consent are required; availability of specific models or plans is not guaranteed. Do not use real credentials until the host contract is verified.

## 中文说明

本项目以 **Sign in with ChatGPT** 为核心，而不是复用 Codex CLI 登录身份。V2 使用独立 Provider ID `openai-chatgpt-official`，不会直接迁移旧版 OAuth Token。适用条件、宿主接口和真实账号联调通过后再安装。旧版兼容升级单独管理。

## Development

See [the integration and migration notes](docs/UPGRADE.md). Use Node.js 22+ and TypeScript 5.8.3 for local validation. Source code is not a signed or production-ready Alma package.

## References

- [Sign in with ChatGPT documentation](https://developers.openai.com/siwc)
- [Upstream Alma plugin](https://github.com/yetone/alma-plugins/tree/main/plugins/openai-codex-auth) (README identifies the upstream plugin as MIT-licensed).
- [ChatGPT usage settings](https://chatgpt.com/settings/usage)

OpenAI and ChatGPT are trademarks of their respective owner. This project is not affiliated with or endorsed by OpenAI.
