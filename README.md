# Sign in with ChatGPT for Alma

**English** · [简体中文](README.zh-CN.md) · [Alma](https://alma.now) · [OpenAI integration guide](https://developers.openai.com/siwc/token-sharing-open-source)

Use models available to your ChatGPT account in Alma without setting up an API key. This independent community provider opens OpenAI sign-in in your browser, loads your account's model catalog and sends requests to the public Responses API. Requests use your ChatGPT plan allowance when you grant permission.

| Plugin ID | Build | Tested desktop |
| --- | --- | --- |
| `sign-in-with-chatgpt` | `0.1.0+cache.2` | Alma 0.4.2798 on macOS arm64 |

## Before you install

- Use Alma **0.4.2768 or later** on the same device as your browser. The plugin needs an external browser, IPv4 loopback access, WebCrypto and Alma Secret Storage.
- Install **Node.js 22 or later**, npm and Git to build the plugin.
- Use an account and workspace eligible for [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source). Model access and limits depend on your plan, workspace policy and consent. This integration uses its own OAuth registration and works independently of the OpenAI Codex Auth plugin.

> [!IMPORTANT]
> **Upgrading from 0.1.0** — Back up the old plugin directory outside Alma's plugin folder before replacing it. On activation, this build migrates valid legacy account records to one version 2 record in Alma Secret Storage. The original 0.1.0 build cannot read that record. Restoring only the old plugin files will not roll back the stored session.

## Build and install

```sh
git clone https://github.com/become2206/alma-sign-in-with-chatgpt.git
cd alma-sign-in-with-chatgpt
npm ci
npm run build
```

1. Open **Settings → Plugins → Open Folder** in Alma. On the tested Mac the folder was `~/.config/alma/plugins/`. For a running local instance, `GET /api/plugins-path` also returns the active folder in `globalPath`.
2. Create a folder named `sign-in-with-chatgpt` there. Copy the **contents of `build/`** into it. The manifest and entry point must be directly inside the plugin folder.
3. Restart Alma to load the compiled CommonJS modules. In **Settings → Plugins**, check that **Sign in with ChatGPT** is enabled and review its permissions.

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

To reproduce the versioned layout used for the cache fix, run `python3 package.py` after building and install the contents of `releasev2/` as a complete plugin. This layout uses `runtime-v2/main.js` to avoid reusing old modules during a hot reload. The output directory must not already exist.

## Connect and send a message

1. In **Settings → Providers**, select **Sign in with ChatGPT** and click **Connect**. If Alma displays a sign-in dialog, choose **Open login page**.
2. Check that the sign-in page is on `auth.openai.com`. The application name is **Alma**. Choose your account and workspace, review the requested permissions and approve ChatGPT plan usage if you agree.
3. Complete the flow within five minutes. When the browser reports that the callback was received, return to Alma and check for **Connected**. You never need to paste a callback URL or token into Alma.
4. Fetch the model list and **enable a model** in the provider settings. Open a chat, select that model under **Sign in with ChatGPT** and send a short message. A model can be listed in settings before it is enabled in the chat picker.

For a returning account, choose its saved registration when prompted. Each registration keeps separate credentials. Switching accounts cancels requests made with the previous selection. Sign-out attempts to revoke the renewable session, clears local tokens and retains the registration for future sign-in. You can check usage in [ChatGPT Settings](https://chatgpt.com/settings/usage).

## How it works

- **Registration and callback.** Alma 0.4.2768's `ui.startOAuthFlow()` returns `code` and `state` but omits the issued `client_id` required for [first-time registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). The plugin binds an available port on `127.0.0.1` before opening a one-use local launch link. The browser returns to `http://127.0.0.1:<port>/auth/callback`. A fixed page title and a history update remove the query string from the current address.
- **Identity and sessions.** Each attempt uses PKCE S256, a fresh state and a nonce. The plugin checks the ID token's RS256 signature against OpenAI's published keys, validates the issuer, audience, timing, nonce and subject, and checks granted scopes. It [refreshes credentials](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) per registration and serializes concurrent refreshes.
- **Models and chat.** The plugin reads `GET /v1/models` and uses the returned model identifiers. It sends conversation context to `POST /v1/responses` on `api.openai.com` with `store: false` and `stream: true`. It checks for `response.completed` and can assemble a JSON response for callers that request one. See [models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) and [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).

### Prompt caching and usage protection

When Alma supplies a conversation key, the plugin derives an opaque identifier per account, model and conversation. It sends the same value in the `session-id` header and `prompt_cache_key`. When history grows by appending items, previously loaded tools keep their positions and new tools appear at the end. Removing a tool or changing its definition rebuilds the list from current permissions.

Local `AlmaCache` entries report input and cached token counts and prefix comparisons. The `echo=same` flag indicates a matching key. Check `cached` for the actual hit count. A cold start, compaction or a changed prefix can reduce reuse.

If two consecutive steps each have at least 64,000 input tokens and less than 10% cached input, the plugin stops the next consecutive tool follow-up in that turn with a local HTTP 400 (`local_cache_guard`). Completed tool actions remain in effect. Check their results before sending a new message.

### Permissions

| Permission | Purpose |
| --- | --- |
| `network:fetch` | Make HTTPS requests to OpenAI |
| `network:localhost` | Receive the browser callback on this device |
| `network:domain:auth.openai.com` | Authorize, exchange and refresh tokens, verify identity and revoke sessions |
| `network:domain:api.openai.com` | Fetch models and send inference requests |
| `providers:manage` | Register the provider in Alma |
| `notifications` | Show sign-in, usage and revocation notices |
| `system:openExternal` | Open the one-use local launch link in the browser |

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Plugin missing | Check that `manifest.json` is directly under `sign-in-with-chatgpt/`, then restart Alma. |
| Link expired or sign-in stalled | Start a new connection on the same device. Closing the browser may leave the previous attempt active until the five-minute timeout. |
| Connected but no models in the picker | Check plan consent, fetch the catalog again and enable a model. |
| Sign-in required again | Choose the saved registration for that account. A temporary network failure does not require deleting it. |
| HTTP 429 | Check your usage allowance and wait for the limit to reset. |
| Remote revocation unconfirmed | Disconnect the app in ChatGPT settings. |

## Verification

Run `npm test` after `npm ci`. It rebuilds the plugin and runs **55 tests** using local HTTP listeners, generated signing keys and simulated services. No ChatGPT account or plan usage is required for this suite.

On Alma 0.4.2768, desktop testing covered browser sign-in, model discovery, streaming and non-streaming text responses, conversation context and session recovery after restart. The final callback page cleanup was checked with a synthetic browser callback. Token rotation, remote revocation and multi-account isolation were tested with fixtures. Other desktop platforms and individual model capabilities may differ.

## Privacy

OpenAI receives the conversation context sent for inference. This authorization does not grant access to your existing ChatGPT chat history. Keep authorization links, callback URLs, cookies, tokens and authorization headers out of issues, screenshots and logs.

This community project is independent of OpenAI and Alma. Follow the [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) and review the [app eligibility guidance](https://developers.openai.com/siwc/token-sharing-open-source) before distributing a paid or remotely hosted integration. See also the [Alma plugin repository](https://github.com/yetone/alma-plugins).
