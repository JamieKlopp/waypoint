# Waypoint

Waypoint is a self-hosted project board. It combines Kanban boards with Timeline and Gantt views, task dependencies, and an optional AI project builder. It runs as one Node.js server with a SQLite database, so it works on a laptop, a small server, or an internal network.

## Features

- Kanban boards with lists, cards, labels, checklists, comments and threaded replies, attachments, and card covers
- Timeline and Gantt views with start and due dates, milestones, progress, and finish-to-start, start-to-start, finish-to-finish, and start-to-finish dependencies
- Undo and redo on the Timeline and Gantt views
- Spreadsheet-style columns you can drag to resize, plus collapsible columns and in-cell assignee dropdowns
- AI Project Builder: type or speak a prompt on the Timeline or Gantt view, and a webhook runner turns it into tasks and dependencies
- Multi-user accounts, roles, and one-time invite links
- Live updates over server-sent events, so open tabs refresh when someone else changes a board
- Board themes, custom theme designer, backgrounds, and an optional instance theme pack
- Feedback button, activity feed, search, calendar, board import, optional Jira sync, and read-only Miro embeds
- Installable web app (PWA)

## Quick start with Docker Compose

```bash
git clone https://github.com/JamieKlopp/waypoint.git
cd waypoint
WAYPOINT_PASSWORD='choose-a-long-password' docker compose up --build
```

Open http://localhost:3000 and sign in with that password. Data is stored in the `waypoint-data` volume.

## Quick start with Node.js 22

Requires Node.js 22.13 or newer.

```bash
npm ci
npm run build
WAYPOINT_PASSWORD='choose-a-long-password' npm start
```

For development with live reload:

```bash
npm run dev
```

`npm run seed` creates the generic "Product Launch Demo" board when the workspace has no people yet. Set `WAYPOINT_SEED=none` to start empty.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `WAYPOINT_PASSWORD` | none | Shared site password. Required in password mode unless `WAYPOINT_PASSWORD_HASH` is set. |
| `WAYPOINT_PASSWORD_HASH` | none | Password hash from `npm run hash-password`. |
| `WAYPOINT_HOST` | `0.0.0.0` | Listen address. |
| `WAYPOINT_PORT` | `3000` | Listen port. |
| `WAYPOINT_DATA_DIR` | `./data` | Directory for `waypoint.db` and uploads. |
| `WAYPOINT_SEED` | `sample` | `sample` seeds the demo board on an empty workspace; `none` skips it. |
| `WAYPOINT_WORKSPACE_NAME` | `Waypoint Workspace` | Workspace name stored on first start. |
| `WAYPOINT_APP_NAME` | `Waypoint` | Name shown in the UI, page titles, and the web app manifest. |
| `WAYPOINT_APP_TAGLINE` | short Waypoint description | Tagline shown in the manifest and available to the UI. |
| `WAYPOINT_THEME_PACK` | unset | Path to a theme pack JSON file for instance branding. |
| `WAYPOINT_AUTH_MODE` | `password` | `password`, or `header` behind a trusted reverse proxy. |
| `WAYPOINT_BASE_PATH` | `/` | Serve under a sub-path. |
| `WAYPOINT_PUBLIC_URL` | unset | Public address of this server, advertised in the OpenAPI spec and MCP discovery metadata. |
| `WAYPOINT_AI_WEBHOOK_URL` / `WAYPOINT_AI_WEBHOOK_SECRET` | unset | AI Project Builder webhook. Off unless both are set. |
| `WAYPOINT_AI_PROVIDER`, `WAYPOINT_AI_API_KEY`, `WAYPOINT_AI_MODEL`, `WAYPOINT_AI_BASE_URL` | unset | BYOAI provider for the AI Project Builder, used when no settings are saved in the UI. |
| `WAYPOINT_ENCRYPTION_KEY` | unset | Secret used to encrypt saved AI provider API keys (falls back to `WAYPOINT_SESSION_SECRET`). |
| `WAYPOINT_FEEDBACK_WEBHOOK_URL` / `WAYPOINT_FEEDBACK_WEBHOOK_SECRET` | unset | Called when feedback is submitted. Off unless both are set. |
| `WAYPOINT_SYNC_WEBHOOK_URL` / `WAYPOINT_SYNC_WEBHOOK_SECRET` | unset | Called when a Miro sync is requested. Off unless both are set. |
| `WAYPOINT_SYNC_BOARD_IDS` | unset | Comma-separated board ids that offer on-demand Miro sync. |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | unset | Optional Jira integration. |

See `.env.example` for the full list.

## Instance branding and theme packs

Set `WAYPOINT_APP_NAME` and `WAYPOINT_APP_TAGLINE` to rename an install. For logos, colors, and extra board themes, point `WAYPOINT_THEME_PACK` at a JSON file. Assets named in that file are served from `/branding/...`. A sample pack is in `examples/theme-pack`. Details are in [ARCHITECTURE.md](ARCHITECTURE.md).

## AI agent connectors

Waypoint ships with a built-in [Model Context Protocol](docs/AI-CONNECTORS.md) server (`/mcp`, plus a stdio bridge), an OpenAPI 3.1 spec (`/api/openapi.json`), and scoped API tokens, so Grok Bot, Gemini, Meta Muse, Claude, ChatGPT, Cursor, and other agents can read and update boards. Create tokens from the account menu under **AI Connectors**. See [docs/AI-CONNECTORS.md](docs/AI-CONNECTORS.md). The same dialog has a **BYOAI Provider** tab where admins connect the workspace's own AI provider for the in-app AI Project Builder.

## AI Project Builder

The builder can run on your own AI account (BYOAI): a workspace admin picks Google Gemini, OpenAI, Anthropic, xAI, or a local Ollama / OpenAI-compatible server under **AI Connectors**, **BYOAI Provider**, and Waypoint calls that provider directly. Saved API keys are encrypted at rest. Alternatively, the builder can use a webhook runner, which is off until `WAYPOINT_AI_WEBHOOK_URL` and `WAYPOINT_AI_WEBHOOK_SECRET` are set. When a user submits a prompt, Waypoint POSTs a JSON job to that URL with an `X-Waypoint-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` header.

The runner, which can be a webhook automation or any service that calls a language model, then talks back to Waypoint from the same machine:

- `GET /api/internal/ai-pm-board/:boardId` reads the board's lists, tasks, and dependencies
- `POST /api/internal/ai-pm-status` updates the job status shown in the UI
- `POST /api/internal/ai-pm-apply` applies actions such as `create_task`, `update_task`, `add_dependency`, and `remove_dependency`

These internal endpoints accept only direct loopback requests.

## Roadmap

- Published container images
- More import options

## Mobile apps

Native iOS and Android apps are built with Capacitor. They bundle the web client and connect to any self-hosted Waypoint server. See [docs/MOBILE.md](docs/MOBILE.md). The default look is the Modern Chartroom brand; see [docs/BRAND.md](docs/BRAND.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Copyright (c) 2026 Jamie Klopp.

Waypoint is dual-licensed:

- **Open source:** [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
- **Commercial License:** available from Jamie Klopp for organizations that want to use, modify, or host Waypoint without the AGPLv3 copyleft obligations. See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).

The bundled fonts Plus Jakarta Sans, Inter, and JetBrains Mono are licensed separately under the SIL Open Font License 1.1.
