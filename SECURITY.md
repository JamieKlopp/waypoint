# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting if it is enabled, email **security@woodstack.ai**, or contact Klopp US LLC privately via https://woodstack.ai.

Include the version or commit, steps to reproduce, and the impact. We will acknowledge the report and keep you updated.

## Enterprise security architecture

- **Tenant isolation:** Each Woodstack deployment runs as an isolated instance with its own SQLite database (`WOODSTACK_DATA_DIR`) and file upload store—no shared multi-tenant database tables.
- **Role-based access control (RBAC):** Per-member workspace and board roles (`admin`, `member`, `viewer`) enforce least-privilege permissions server-side across the web UI, REST API, and MCP server.
- **Per-tenant encryption keys:** Saved BYOAI provider API keys, OIDC client secrets, and outbound webhook secrets are encrypted at rest with AES-256-GCM using each tenant's `WOODSTACK_ENCRYPTION_KEY` (with `WAYPOINT_ENCRYPTION_KEY` supported as a legacy fallback).
- **First-Class Agent Members & scoped tokens:** AI agents operate as distinct `agent` members (`member_type = 'agent'`) with their own identity, RBAC role, activity attribution, and revocable, optionally expiring bearer tokens (`wp_...`) or OAuth 2.1 access tokens (`wo_...`)—never impersonating a human user. Agent members cannot sign in via interactive password login, and API/OAuth tokens are blocked from password, session, token-management, agent-management, SSO, and AI-provider administration endpoints.
- **Outbound SSRF protection:** Outbound webhooks and OIDC discovery/token requests enforce strict SSRF protection, blocking loopback, RFC1918 private networks, link-local / cloud metadata (`169.254.169.254`), and private IPv6 ranges.
- **Audit logging:** Workspace and board activity logs plus the Admin Console audit log record user and agent actions; tamper-evident immutable audit logging is on the enterprise roadmap.
- **Identity & SSO:** Shared workspace password auth, per-member email + password auth, and trusted reverse-proxy header auth (`WOODSTACK_AUTH_MODE=header`) ship in the open-source core. **Enterprise OIDC SSO (Phase A: Okta, Microsoft Entra ID, Google Workspace, and custom OIDC providers with mandatory PKCE `S256` and JWKS `RS256`/`ES256` ID-token verification)** is implemented behind the commercial Enterprise gate (`WOODSTACK_SSO_ENABLED=true`, off by default — see `docs/SSO-ARCHITECTURE.md`). **SAML 2.0 and built-in MFA (TOTP/WebAuthn)** remain Phase B on the Enterprise roadmap.

## Deployment hardening notes

- Set a long site password, preferably as `WOODSTACK_PASSWORD_HASH` (or legacy `WAYPOINT_PASSWORD_HASH`).
- Set a unique, high-entropy `WOODSTACK_ENCRYPTION_KEY` per deployment before storing BYOAI provider API keys, webhook secrets, or OIDC client secrets.
- Put Woodstack behind HTTPS in production.
- The internal AI Project Builder and Miro sync endpoints accept only direct loopback requests.
- Webhook secrets, OAuth tokens, and API keys are read from the environment or encrypted/hashed storage and are never logged.
