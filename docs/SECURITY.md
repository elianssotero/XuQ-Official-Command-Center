# Security notes

- The deployed application must be behind Cloudflare Access. A public GitHub repository does not mean the deployed app should be public.
- API routes require a valid Cloudflare Access JWT; the Worker checks RS256 signature, issuer, expiry, and configured audience.
- Every state-changing API method passes a shared same-origin JSON boundary before route processing; the guard requires an exact Origin match and a strict `application/json` media type (optional parameters such as charset are accepted). Request bodies are cloned and bounded to 1 MiB before route processing, without consuming the body used by handlers. This applies to workspace CRUD, backup import, approvals, and provider routes—not only integrations.
- The shared request guard has focused tests for valid JSON, charset parameters, cross-origin requests, missing Origin, text/plain, JSONP, and malformed media types.
- Every project and shortcut query is scoped to the authenticated JWT subject.
- External shortcut links use `target="_blank"` with `rel="noopener noreferrer"`.
- User-entered text is escaped before rendering.
- URLs accept only HTTP and HTTPS.
- Security headers include a restrictive Content Security Policy, frame denial, MIME sniffing protection, and a strict referrer policy.
- No secrets are stored in source control.
- Backups contain personal shortcut data. Store downloaded backups privately and do not commit them.
- Review the Cloudflare Access policy and Worker configuration before entering personal information.


## Provider credential vault

- Provider credentials are encrypted inside the Cloudflare Worker before any D1 write. The vault uses AES-256-GCM, a fresh 96-bit IV for every encryption, and a 128-bit authentication tag.
- Authenticated additional data binds ciphertext to the XûQ Central Command Center domain, owner ID, connection ID, and encryption version. Copying ciphertext to another owner or connection must fail authentication.
- The only supported master-key binding is `PROVIDER_CREDENTIAL_ENCRYPTION_KEY`, configured as a Cloudflare Worker secret containing the base64url encoding of exactly 32 random bytes.
- Never put this key in `wrangler.toml` vars, D1, GitHub files/secrets, browser code, URL parameters, or logs. Never send the key or provider tokens in ChatGPT messages.
- The key is not configured yet. No provider credentials have been stored, and migration 0005 has not been applied to production.
- Do not rotate or replace the key until a versioned key-rotation and re-encryption procedure is implemented and verified. Existing ciphertext is not recoverable without its original key.
- Credential store/delete operations write redacted audit summaries only. Credential payloads must never be logged or returned from API routes.
- Removing a local encrypted credential does not revoke the token at the upstream provider. A future disconnect workflow must separately implement and verify provider-side revocation where supported.


## Cloudflare read-only integration

- Cloudflare token verification and provider API calls execute only in the Worker. The browser submits the token over a same-origin JSON request protected by Cloudflare Access; the UI masks the field and keeps the token only in transient memory until connection or dialog close.
- The Worker verifies that the token is active and lists accessible accounts before allowing the owner to select an account. The token is encrypted with the AES-GCM vault before it is persisted in D1.
- The first adapter exposes only account health checks and read-only discovery for Workers scripts and D1 databases. It does not deploy Workers, edit D1, change account settings, or perform destructive operations.
- Discovery accepts only fixed Cloudflare API paths and supported resource types. Results are normalized to a bounded allowlist of metadata fields; upstream response bodies, token material, and arbitrary provider metadata are never returned to the browser.
- The shared global same-origin JSON boundary applies to provider verification, connection, health-check, and discovery routes. Routes that parse request bodies use bounded JSON parsing; the global boundary itself validates origin and media type before route processing.
- A real connection cannot be activated until the credential-vault migration and Worker encryption secret are explicitly approved and configured. Do not paste provider tokens into ChatGPT messages or commit them to GitHub.

- Disconnecting a Cloudflare account from the Command Center deletes only the local encrypted credential and marks the connection disconnected. It does not revoke the upstream Cloudflare token; the UI states this explicitly. A separate provider-side revocation workflow is not implemented.


## Central action policy

- Every non-read operation must pass the central action-policy gate before a provider or internal action is executed.
- The gate requires matching owner identity, a connected provider account, and the exact required capability.
- All non-read actions require a time-limited, unused approval bound to the exact owner, actor, action, and target. A generic or stale approval is not sufficient.
- Staging writes, production writes, external execution, and paid AI each have independent default-disabled gates in addition to explicit approval.
- The policy module and shared execution gate are implemented and unit-tested. The gate loads the exact owner/actor/action/target approval, evaluates independent feature flags, and conditionally consumes the approval before returning an allowed decision. No provider mutation route is enabled yet; every future sensitive mutation/execution endpoint must call this gate and stop unless it returns `allowed: true`.


## Persistent approval lifecycle

- Approval requests are bound to an owner, requester, exact action, target type, target ID, risk level, and environment.
- Only the authenticated owner may approve or reject a pending request. Approved requests are time-limited.
- The database preserves approval history in append-only events and blocks changes to the identity of an approval request.
- An approval can be consumed only once. The execution service must use the conditional update as a replay guard immediately before running an approved action; if consumption fails, the action must not execute.
- The D1 schema, service, APIs, and Approval Center UI are implemented in the open architecture PR. Approval consumption is not yet connected to an execution path; enforcement at every future sensitive mutation/execution endpoint remains pending.


## GitHub App installation configuration

The GitHub App installation callback is owner-authenticated through the existing Cloudflare Access session and uses a one-time state value whose SHA-256 digest is stored in D1. State is bound to the authenticated owner, expires after ten minutes, and is consumed with a conditional single-use update. Only Organization installations matching the configured App ID are accepted.

Required Worker configuration is `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_SLUG`, and the existing `PROVIDER_CREDENTIAL_ENCRYPTION_KEY`. The App ID, private key, and encryption key must be Worker secrets/secure bindings; the slug is non-secret configuration. Do not paste secret values into chat, commit them, or configure them without explicit owner approval.

Configure the GitHub App's Setup URL to `https://xuq-central-command-center.xuq-official.workers.dev/api/github/installations/callback`. The Worker hostname remains protected by Cloudflare Access; the owner must complete installation in the same authenticated browser session so the callback can recover the initiating owner identity. Grant only read permissions needed for organization metadata and repository metadata. Do not grant contents write, administration, workflow write, issue write, or pull-request write permissions for this read-only phase.

Installation identifiers are stored inside the encrypted credential vault, never in plaintext connection metadata. Installation access tokens are minted on demand, held only in Worker memory, and never returned to browser code. Disconnect removes the local encrypted reference but does not uninstall the GitHub App; uninstall/revocation must be performed in GitHub.


## Supabase Management API connection

Supabase uses a Personal Access Token (PAT) sent only from the browser to the protected Worker over the same-origin JSON endpoint. The Worker verifies it through the Management API organizations endpoint, then stores the PAT only through the AES-256-GCM credential vault. The browser receives organization identifiers and names only; the PAT is never returned, persisted in browser storage, or written to audit details.

For least privilege, use a scoped token with only **Organizations: Read** and **Organization Projects: Read** permissions for the intended organization. Do not use a legacy full-access PAT. The adapter currently performs only GET requests to list organization metadata and projects. It does not access database contents, API keys, secrets, logs, or execute SQL.

Disconnect deletes the locally encrypted PAT and marks the connection disconnected; it does not revoke the PAT upstream. Revoke the token separately in Supabase if it should no longer be valid.


## Vercel read-only integration

The current Vercel adapter accepts a Vercel access token only through the protected same-origin Worker API, verifies the authenticated user and accessible teams, and stores the token only through the AES-256-GCM credential vault. The adapter uses GET requests only for user, team, and project inventory. It returns normalized metadata and read/inspect capabilities; it does not create deployments, change projects, read environment-variable values, or perform provider mutations. The current flow uses a manually supplied access token; OAuth authorization-code exchange, refresh-token rotation, and provider-side revocation are not implemented. Use a read-only token with the narrowest available scope. No token or encryption secret has been configured by this change.


## Task Engine execution boundary

The Task Engine stores owner-scoped tasks, dependencies, append-only task events, and future run records. The current API supports task registration and status changes only. It does not dispatch agents, run automations, or execute provider operations. Task-run rows are a schema foundation; no task execution endpoint is enabled. Any future execution path must pass the central risk policy and exact-target one-time approval gate before it can run.


## AI Workforce execution boundary

Agent profiles contain descriptive metadata, capability labels, provider/model identifiers, and an operating mode only. The current implementation does not store provider credentials in agent profiles, call AI models, spend paid AI credits, or execute agents. Task assignments are proposals and owner-managed status records. Any future execution must use a separately configured provider connection and pass the central action-risk policy and exact-target approval-consumption gate. No external MCP action is activated by this foundation.


## MCP registry security boundary

- MCP server registration is owner-scoped and accepts HTTPS endpoints only. Local/private IPv4 and local/private IPv6 destinations and credential-bearing URLs are rejected before any network request is considered.
- Server registration does not contact the remote endpoint. Health status remains unverified; protocol health checks and remote tool discovery are not implemented.
- Server credentials use AES-256-GCM with a distinct MCP-specific authenticated-encryption context bound to owner ID and server ID. Credential payloads are never returned by registry read APIs.
- Server and tool metadata are owner-scoped. Tool schemas are bounded JSON objects, risk classifications are explicit, and tool records are disabled at both the API and database layers.
- Revoking a server removes its locally encrypted credential and records a redacted append-only event. It does not revoke any credential at the upstream MCP provider.
- No MCP transport, discovery, tool invocation, or external execution is enabled. A future outbound protocol client requires SSRF-safe DNS/IP validation, redirect controls, timeouts, response limits, tool allowlists, argument validation, data-boundary controls, central policy integration, and explicit owner approval before activation.

## Administration boundary

- Administration profile, workspace preference, and in-app notification records are scoped to the authenticated Cloudflare Access subject.
- Role definitions are static metadata for owner, administrator, operator, and viewer. The database protects the single owner membership and makes role definitions immutable.
- Additional membership invitations, delegated role assignment, session/device management, and account recovery are not enabled. The role catalog is not an authorization grant; no non-owner identity is provisioned by this feature.
- Administrative changes append owner-scoped audit events. Audit actors must be active members of the same owner account. Event updates and deletes are blocked by database triggers.
- In-app notification preferences do not configure email, push, or third-party delivery.

## API mutation rate limiting

- State-changing API requests pass a D1-backed atomic fixed-window limiter after the shared same-origin JSON and body-size boundary.
- Buckets are scoped by authenticated owner, route class, and one-minute window. Credential writes receive the strictest limit; approvals, Administration, MCP, Task, and general mutations have separate limits.
- Exceeded limits return HTTP 429 with a Retry-After header. The limiter fails closed if its migration or D1 storage is unavailable.
- Old rate-limit buckets are automatically pruned after 24 hours. GET, HEAD, and OPTIONS requests are not counted.
- This is an application-level abuse control, not a substitute for Cloudflare WAF, bot management, or infrastructure-level rate limiting.
