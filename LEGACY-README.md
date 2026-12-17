# OpenAI Codex Auth (legacy compatibility)

This maintenance release is based on upstream v1.10.0. Existing credentials are
kept in Alma secret storage. The plugin still relies on the existing private
Codex backend and is not a new official OpenAI integration. Use the separate
experimental Sign in with ChatGPT provider for the official API migration once
its host contract has been verified. No account may be automatically selected
or used to bypass a usage limit. See https://chatgpt.com/settings/usage.

## Usage and compatibility

- Connect via Alma provider settings. The host must return OAuth callback `state`
  (or a trusted `callbackUrl` containing it); a code-only host is intentionally
  rejected. If your Alma build does not expose it, update the host first.
- If an account requires reauthentication, sign in again. Temporary network
  errors no longer erase saved accounts. Select accounts explicitly; no quota
  failover. Do not share or export tokens.
- In 1.11.0, fetch models for the selected account. Cached models are advisory;
  server authorization is authoritative. Legacy image models are still advertised
  separately; their availability is not guaranteed. Ultra is not an implementation
  of official client-side multi-agent orchestration.
- Do not distribute this release as a supported public API integration. Follow
  OpenAI terms and Alma's plugin distribution requirements.
- Use the original plugin build pipeline; the public plugin-api types are older
  than the provider and OAuth host interfaces used by this source. An installed
  Alma integration test is required before release.
