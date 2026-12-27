# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use the repository's private vulnerability reporting if it is enabled, email **security@woodstack.ai**, or contact Klopp US LLC privately via https://woodstack.ai.

Include the version or commit, steps to reproduce, and the impact. We will acknowledge the report and keep you updated.

## Enterprise security architecture

- **Tenant isolation:** Each Woodstack deployment runs as an isolated instance with its own SQLite database (`WOODSTACK_DATA_DIR`) and file upload store—no shared multi-tenant database tables.
- **Role-based access control (RBAC):** Workspace and board roles enforce least-privilege permissions across the web UI, REST API, and MCP server.
- **Per-tenant encryption keys:** Saved BYOAI provider API keys are encrypted at rest with AES-256-GCM using each tenant's `WOODSTACK_ENCRYPTION_KEY` (with `WAYPOINT_ENCRYPTION_KEY` supported as a legacy fallback).
- **Scoped, expiring API & MCP tokens:** Connectors use scoped (`read` / `write`), revocable, optionally expiring bearer tokens (`wp_...`) that are blocked from password, session, token-management, and AI-provider administration endpoints.
- **Audit logging:** Workspace and board activity logs record user actions; tamper-evident immutable audit logging is on the enterprise roadmap.
- **Identity roadmap:** Password auth and trusted reverse-proxy header auth are shipped today. Multi-factor authentication (MFA) and native SAML 2.0 / OIDC SSO are planned roadmap items and are **not** yet shipped.

## Deployment hardening notes

- Set a long site password, preferably as `WOODSTACK_PASSWORD_HASH` (or legacy `WAYPOINT_PASSWORD_HASH`).
- Set a unique, high-entropy `WOODSTACK_ENCRYPTION_KEY` per deployment before storing BYOAI provider API keys.
- Put Woodstack behind HTTPS in production.
- The internal AI Project Builder and Miro sync endpoints accept only direct loopback requests.
- Webhook secrets and API keys are read from the environment or encrypted storage and are never logged.
