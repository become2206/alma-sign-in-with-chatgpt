# Sign in with ChatGPT for Alma

[中文文档](README.zh-CN.md) · [Alma](https://alma.now) · [Sign in with ChatGPT documentation](https://developers.openai.com/siwc/token-sharing-open-source)

Connect your ChatGPT account to Alma using **Sign in with ChatGPT**. With your consent and an eligible ChatGPT plan, use supported OpenAI models in Alma without creating an API key.

> [!NOTE]
> This is an independent community plugin, currently in development (0.1.0). The authentication and request-handling modules have passed local automated tests. End-to-end authorization in the Alma desktop application has not yet been verified. Use a compatible local host and confirm eligibility before connecting a real account.

## Features

- **Sign in with ChatGPT** — browser-based OAuth 2.0 sign-in with dynamic client registration, PKCE, state and nonce.
- **No API key setup** — authorize eligible ChatGPT plan usage directly through your own account.
- **Dynamic model discovery** — display the models made available to the selected account, with model-specific context and reasoning metadata where provided.
- **Streaming responses** — receive real-time Responses API events, with handling for interrupted streams and non-streaming callers.
- **Account management** — keep separate account registrations, select an account explicitly and reauthorize when required.
- **Credential protection** — validate signed ID tokens, keep tokens in Alma secret storage, refresh credentials and attempt remote session revocation at sign-out.

## Requirements

- Alma desktop with a compatible provider API and full OAuth loopback callback support.
- A ChatGPT account eligible for [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source), and consent to the requested permissions.
- Node.js 22 or later and npm to build from source.

Model availability and usage allowances depend on your account, authorization, workspace and plan. This plugin does not grant additional usage or access to models that your account cannot use.

## Installation

This repository provides source code. It is not currently listed in the Alma marketplace.

### Build from source

```bash
git clone https://github.com/become2206/alma-sign-in-with-chatgpt.git
cd alma-sign-in-with-chatgpt
npm install
npm run build
```

The build creates a `build/` directory containing `manifest.json`, `main.js` and the compiled `lib/` modules. For development, copy the entire contents of that directory into a new `sign-in-with-chatgpt` folder in your Alma plugins directory.

| Platform | Plugin directory (default) |
| --- | --- |
| macOS | `~/Library/Application Support/Alma/plugins/` |
| Windows | `%APPDATA%/Alma/plugins/` |
| Linux | `~/.config/Alma/plugins/` |

Open **Settings → Plugins** and refresh the plugin list, or restart Alma. These paths follow [Alma's plugin documentation](https://github.com/yetone/alma-plugins#installation). Actual loading and packaging compatibility still need desktop validation.

## Usage

### Connect your ChatGPT account

1. Open **Settings → Providers** in Alma.
2. Select **Sign in with ChatGPT** and choose **Connect**.
3. Sign in through the OpenAI authorization page in your browser.
4. Review the requested identity and ChatGPT plan permissions, then approve them if you agree.
5. Return to Alma after the browser completes the local OAuth callback.

The plugin verifies the callback and token identity before saving the session. No manual API key or token paste is needed.

### Choose a model

Once connected, fetch the available models from the provider settings and select a model in Alma's model picker. The catalog is retrieved for the selected account rather than hard-coded. Model-dependent reasoning options are exposed when supplied by the catalog.

### Manage your account

Select a connected account explicitly in the provider settings, or reauthorize it if its session expires. Sign out to clear local tokens and request revocation. Review usage and disconnect authorized applications in [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage).

## Technical details

| Component | Implementation |
| --- | --- |
| Provider ID | `sign-in-with-chatgpt` |
| Authorization | OAuth 2.0 authorization code with PKCE (S256) |
| Registration | Dynamic, account-specific OAuth client ID |
| Callback | `http://127.0.0.1:1455/auth/callback` |
| Identity | OIDC ID token validation using issuer JWKS (RS256) |
| Model catalog | `GET https://api.openai.com/v1/models` |
| Inference | `POST https://api.openai.com/v1/responses` |
| Request mode | `store: false`, `stream: true` |
| Storage | Alma protected secret storage |

The host must start the loopback listener before opening the browser and return the complete callback URL, including the authorization state and, for new registrations, the issued client ID. A callback containing only an authorization code is not sufficient.

### Permissions

| Permission | Purpose |
| --- | --- |
| `network:fetch` | OAuth and model requests |
| `network:localhost` | Local OAuth callback |
| `network:domain:auth.openai.com` | Sign-in, token exchange, refresh and revocation |
| `network:domain:api.openai.com` | Model discovery and Responses API |
| `providers:manage` | Register the Alma provider |
| `notifications` | Sign-in and usage notifications |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Sign-in does not complete | Check the Alma callback contract, browser consent and whether port 1455 is available. |
| No models are displayed | Confirm account authorization and refresh the provider's model list. |
| Authorization expired | Reconnect the same account. Temporary network errors do not require deleting saved credentials. |
| HTTP 429 | Check your ChatGPT usage allowance and retry after the applicable limit resets. |
| Remote sign-out not confirmed | Disconnect the app in ChatGPT Settings. |

## Development

```bash
npm install
npm test
```

The tests use simulated OAuth and inference services, including signature verification, token refresh, account separation, SSE parsing and provider registration. They do not require a real ChatGPT account.

```text
.
├── main.ts                # Alma provider
├── manifest.json          # Plugin metadata and permissions
├── lib/
│   ├── auth.ts            # OAuth, identity and account sessions
│   ├── streaming.ts       # SSE processing
│   └── transport.ts       # Same-account authentication recovery
├── tests/
│   └── plugin.test.cjs
├── package.json
└── tsconfig.json
```

## Privacy and responsible use

Credentials are intended to remain in the local Alma runtime's protected secret storage. Never share access tokens, refresh tokens, ID tokens or authorization callback URLs in issue reports. The requested authorization does not provide access to your ChatGPT conversation history.

Use only with your own authorized account, respect applicable usage limits, and follow the [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/). The documented direct plan-usage flow is intended for eligible open-source and locally hosted applications; paid or remotely hosted applications must follow the applicable OpenAI process.

This is an independent project and is not affiliated with, endorsed by, or maintained by OpenAI or Alma.

## References

- [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)
- [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Alma plugin documentation](https://github.com/yetone/alma-plugins)

Thanks to the Alma community for its plugin ecosystem.
