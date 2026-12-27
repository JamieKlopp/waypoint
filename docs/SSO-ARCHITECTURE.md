# Woodstack Enterprise SSO Architecture & Implementation Plan

> **Commercial Enterprise Feature** — Single Sign-On (SSO) and enterprise identity governance are gated behind Woodstack's commercial Enterprise entitlement under [COMMERCIAL-LICENSE.md](../COMMERCIAL-LICENSE.md) (Klopp US LLC). The open-source GNU AGPLv3 core continues to ship with password authentication and trusted reverse-proxy header authentication (`WOODSTACK_AUTH_MODE=header`).

---

## 1. Supported Identity Providers & Phasing

Woodstack targets the three primary enterprise Identity Providers (IdPs) plus standards-compliant custom OIDC providers:

| Identity Provider | Phase A: OIDC (Implemented) | Phase B: SAML 2.0 + MFA (Roadmap) |
| --- | --- | --- |
| **Okta** | Authorization Code + PKCE (`S256`) + JWKS | SAML 2.0 SP/IdP-initiated + SCIM 2.0 |
| **Microsoft Entra ID (Azure AD)** | Authorization Code + PKCE (`S256`) + JWKS | SAML 2.0 SP/IdP-initiated + Group sync |
| **Google Workspace** | Authorization Code + PKCE (`S256`) + JWKS | SAML 2.0 Custom App + Domain enforcement |
| **Custom OIDC / SAML IdP** | Any RFC 8414 / OIDC Discovery 1.0 provider | Any SAML 2.0 IdP with X.509 metadata XML |

### Phase A — OIDC Foundation (Shipped)
- **Protocol:** OpenID Connect 1.0 Authorization Code flow with mandatory **PKCE (`S256`)**, single-use `state` and `nonce`, and cryptographic **JWKS ID-token verification** (`RS256` and `ES256`).
- **Zero new npm dependencies:** Implemented entirely with Node 22 built-in `node:crypto` (`createPublicKey`, `verify`, `randomBytes`, `createHash`, `timingSafeEqual`) and global `fetch`.
- **Identity linking & JIT:** Durable `(workspace_id, provider_issuer, subject)` mapping in `sso_identities` (Migration 20), verified-email linking, and optional Just-In-Time (JIT) provisioning as `member`.
- **Admin API & Login UI:** Admin-only `GET`/`PATCH /api/admin/sso` with AES-256-GCM secret encryption at rest, immutable `admin_audit_log` entries, and a dynamic **"Sign in with <Provider>"** button on the login screen.

### Phase B — SAML 2.0 & MFA (Enterprise Roadmap)
- **SAML 2.0:**
  - Service Provider (SP) metadata endpoint (`GET /api/auth/saml/metadata`), SP-initiated redirect binding (`GET /api/auth/saml/start`), and Assertion Consumer Service (`POST /api/auth/saml/acs`).
  - Support for both **SP-initiated** and **IdP-initiated** flows (with explicit admin opt-in for IdP-initiated to control CSRF risk).
  - Strict XML Signature (XML-DSig) validation on signed `<Response>` and/or `<Assertion>` elements using pinned X.509 IdP certificates, XML canonicalization (C14N), DTD/XXE disabling, assertion `NotBefore`/`NotOnOrAfter` enforcement, `AudienceRestriction`, and `InResponseTo` replay cache.
- **Multi-Factor Authentication (MFA):**
  - **TOTP (RFC 6238)** authenticator app enrollment with encrypted shared secrets and single-use hashed recovery codes.
  - **WebAuthn / FIDO2** passkeys and hardware security keys, with workspace-level "Require MFA for local logins" policy.

---

## 2. Commercial Enterprise Feature-Gate

Enterprise SSO is controlled at the server boundary so self-hosted AGPLv3 instances remain simple and commercial Enterprise instances have an explicit entitlement switch:

- **Environment flags:**
  - `WOODSTACK_SSO_ENABLED=true` (falls back to `WAYPOINT_SSO_ENABLED=true` for backward compatibility).
  - `WOODSTACK_ENTERPRISE_LICENSE` (commercial license key/entitlement verified for Woodstack Enterprise deployments under `COMMERCIAL-LICENSE.md`, Klopp US LLC).
- **Fail-closed behavior when disabled:**
  - `GET /api/auth/sso/providers` returns `200 { enabled: false, providers: [] }`.
  - `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback` return `403 Forbidden` (code `sso_disabled`).
  - The login page hides SSO buttons completely when `enabled` is `false` or no provider is configured.

---

## 3. Identity Lifecycle & Security Controls

### 3.1 OIDC Discovery & SSRF Protection
- Discovery reads `<issuer>/.well-known/openid-configuration` and validates `issuer`, `authorization_endpoint`, `token_endpoint`, and `jwks_uri`.
- All IdP URLs must use `https://` with no embedded credentials, and must not target loopback (`localhost`, `127.0.0.0/8`, `::1`), RFC 1918 private networks (`10/8`, `172.16/12`, `192.168/16`), link-local/cloud metadata (`169.254/16`, `fe80::/10`), or IPv6 ULA (`fc00::/7`).

### 3.2 Transaction State, PKCE & Nonce
- `GET /api/auth/oidc/start` generates:
  - `state`: 32 cryptographically random bytes (base64url)
  - `nonce`: 32 cryptographically random bytes (base64url)
  - `code_verifier`: 32 cryptographically random bytes (base64url) and `code_challenge = BASE64URL(SHA256(code_verifier))` with `code_challenge_method=S256`
- Pending transactions live in memory with a **10-minute TTL**, are **single-use** (deleted immediately upon callback lookup), and expired entries are purged on every request. Replayed or unknown `state` values are rejected with `401` and audited.

### 3.3 Strict ID-Token & Cryptographic Verification
Every ID token returned from `token_endpoint` is verified before trusting any claim:
1. **Algorithm allowlist:** Header `alg` must be `RS256` or `ES256`. `alg: "none"`, symmetric `HS*`, and unknown algorithms are rejected immediately.
2. **JWKS signature verification:** Public key selected from `jwks_uri` by matching `kid` (and `use === "sig"` when present). Verified via Node `crypto.createPublicKey({ key: jwk, format: 'jwk' })` + `crypto.verify`.
3. **Standard claim validation:**
   - `iss`: exact match against configured/discovered issuer.
   - `aud`: matches `clientId` (or array containing `clientId`; if multi-audience with `azp`, `azp === clientId`).
   - `exp`: strictly in the future (allowing 30 s clock skew).
   - `nbf`: if present, not in the future (30 s clock skew).
   - `nonce`: constant-time (`timingSafeEqual`) match against the pending transaction's `nonce`.
   - `sub`: required non-empty subject identifier.

### 3.4 Email Verification & Domain Allowlist
- **Mandatory `email_verified === true`:** Woodstack requires strict boolean `true` on `email_verified`. Missing, `false`, or string values are rejected to prevent unverified account takeover.
- **Optional `allowedDomains`:** When configured (e.g. `["acme.com", "acme.io"]`), the lowercased domain of the verified email must appear in the allowlist.

### 3.5 Account Linking & JIT Provisioning
1. **Subject match first:** Look up `(workspace_id, provider_issuer, sub)` in `sso_identities`. If found, verify the linked member is active (not deactivated or suspended), update `email` and `last_login_at`, and issue a session.
2. **Verified email linking:** If no `sso_identities` row exists, look up an existing workspace member by normalized lowercase email. If active, link `(provider_issuer, sub)` to that member and sign them in. Suspended/deactivated accounts are rejected.
3. **Optional JIT provisioning:** If no member exists and `jitProvisioning` is `true`, Woodstack creates a new member with role **`member`** (SSO JIT **never** auto-grants `admin`), inserts the `sso_identities` link, and signs them in. If `jitProvisioning` is `false`, login is rejected with `403`.

### 3.6 Secret Storage & Encryption at Rest
- OIDC configuration is stored in the SQLite `meta` table under `sso_oidc_config_json`.
- `clientSecret` is encrypted with **AES-256-GCM** using `WOODSTACK_ENCRYPTION_KEY` (reusing the workspace's existing key derivation and encryption helpers).
- Plaintext client secrets are **never** logged, **never** returned by `GET /api/admin/sso` (which exposes only `hasClientSecret: boolean`), and **never** exposed to public endpoints.
- Scoped API tokens (`/api/tokens`) cannot read or modify `/api/admin/sso`.

### 3.7 Immutable Security Audit Logging
All SSO lifecycle events are written to `admin_audit_log`:
- `sso_config_updated`: actor, preset, issuer, enabled flag, JIT flag, allowed domains count, whether client secret was rotated (never the secret itself).
- `sso_login_succeeded`: linked member, issuer, subject, whether JIT-provisioned.
- `sso_login_failed`: sanitized failure reason (e.g. `invalid_state`, `invalid_signature`, `disallowed_algorithm`, `invalid_nonce`, `invalid_audience`, `token_expired`, `email_not_verified`, `domain_not_allowed`, `jit_disabled`, `account_suspended`), issuer, and email when available (never tokens, codes, or secrets).

### 3.8 Break-Glass Local Admin Policy & Session/CSRF Protections
- **Break-glass local admin:** Workspace admins retain local password sign-in so an IdP outage, rotated secret, or misconfigured issuer can never lock out the workspace.
- **Session cookies:** Successful OIDC callbacks issue Woodstack's standard server-side session token in an `HttpOnly`, `SameSite=Lax`, `Secure` (`auto` / `true`) cookie honoring `WOODSTACK_SESSION_DAYS`.
- **CSRF defense:** The random, single-use `state` parameter binds the callback to the initiating Woodstack authorization request.

---

## 4. Provider Setup Quick-Reference

### Common Woodstack Settings
- **Redirect URI (Callback URL):** `https://<your-woodstack-host>/api/auth/oidc/callback`  
  *(If `WOODSTACK_BASE_PATH` is set, e.g. `/woodstack/`, use `https://<host>/woodstack/api/auth/oidc/callback`. Set `WOODSTACK_PUBLIC_URL` so Woodstack constructs the exact external callback URL behind reverse proxies.)*
- **Grant Type:** Authorization Code with PKCE (`S256`)
- **Scopes:** `openid profile email`
- **Claims Used:** `sub` (immutable user ID), `email`, `email_verified` (`true`), `name` (display name), `preferred_username` (optional handle hint)

### Okta
1. In **Okta Admin Console → Applications → Create App Integration**, choose **OIDC - OpenID Connect** → **Web Application**.
2. Set **Sign-in redirect URIs** to `https://<your-woodstack-host>/api/auth/oidc/callback`.
3. Enable **Authorization Code** grant and assign users/groups.
4. In Woodstack (`PATCH /api/admin/sso`):
   - `preset`: `"okta"`
   - `issuer`: `https://<your-org>.okta.com/oauth2/default` (or your custom authorization server URI)
   - `clientId` & `clientSecret`: from the Okta application tab.

### Microsoft Entra ID (Azure AD)
1. In **Microsoft Entra admin center → App registrations → New registration**, add a **Web** redirect URI: `https://<your-woodstack-host>/api/auth/oidc/callback`.
2. Under **Certificates & secrets**, create a client secret.
3. Under **Token configuration**, add optional claims `email` and `verified_primary_email` (or ensure `email_verified` is emitted in the ID token).
4. In Woodstack (`PATCH /api/admin/sso`):
   - `preset`: `"entra"`
   - `issuer`: `https://login.microsoftonline.com/<tenant-id>/v2.0`
   - `clientId`: Application (client) ID; `clientSecret`: secret value.

### Google Workspace
1. In **Google Cloud Console → APIs & Services → Credentials → Create Credentials → OAuth client ID** (Web application).
2. Add **Authorized redirect URI**: `https://<your-woodstack-host>/api/auth/oidc/callback`.
3. Configure the OAuth consent screen as **Internal** (for your Google Workspace organization).
4. In Woodstack (`PATCH /api/admin/sso`):
   - `preset`: `"google"`
   - `issuer`: `https://accounts.google.com`
   - `clientId` & `clientSecret`: from the OAuth client credentials.
   - Set `allowedDomains` to your Google Workspace domain(s), e.g. `["example.com"]`.

---

## 5. API Summary

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `GET /api/auth/sso/providers` | Public | Returns `{ enabled, providers }` for the login page (no secrets). |
| `GET /api/auth/oidc/start` | Public (gated) | Generates PKCE/state/nonce and redirects `302` to the IdP `authorization_endpoint`. |
| `GET /api/auth/oidc/callback` | Public (gated) | Validates state, exchanges code, verifies ID token via JWKS, links/JITs member, sets session cookie, redirects `302` to `/`. |
| `GET /api/admin/sso` | Workspace Admin | Returns sanitized OIDC config + `hasClientSecret` (never plaintext secret). |
| `PATCH /api/admin/sso` | Workspace Admin | Validates and saves OIDC config, encrypts `clientSecret` at rest, writes `admin_audit_log`. |
