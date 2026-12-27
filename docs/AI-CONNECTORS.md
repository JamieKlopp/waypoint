# AI agent connectors

Every Woodstack server includes built-in connectors so AI agents can read and update boards:

- **Model Context Protocol (MCP)** over Streamable HTTP at `/mcp`, plus a stdio bridge (`waypoint-mcp`) for desktop agents.
- **OpenAPI 3.1** description of the REST API at `/api/openapi.json`, for agents and automation tools that import OpenAPI.
- **Discovery metadata** at `/.well-known/mcp.json`.
- **Scoped API tokens** (`wp_...`) with `read` or `read` + `write` access.

These work with Grok Bot, Gemini, Meta Muse, Claude, ChatGPT, Cursor, and any other MCP- or OpenAPI-capable agent.

## 1. Create an API token

1. Sign in to Woodstack.
2. Open the account menu (your avatar, top right) and choose **AI Connectors**.
3. Enter a name, choose **Read only** or **Read + write**, optionally set an expiry, and click **Create token**.
4. Copy the token (`wp_live_...`). It is shown only once. The panel also shows ready-to-copy connection snippets with your server's address filled in.

Tokens act as the person who created them and can only see boards that person can see. Revoke a token from the same panel at any time. Workspace admins can see and revoke anyone's tokens.

| Scope | Allows |
| --- | --- |
| `read` | `GET`/`HEAD` REST requests, read-only MCP tools, and MCP resources |
| `read` + `write` | Everything `read` allows, plus creating and changing boards, lists, cards, comments, checklists, and dependencies |

Only a SHA-256 hash of each token is stored. API tokens cannot create other tokens, change passwords, or switch sessions; those need a normal signed-in session.

Send the token on every request:

```http
Authorization: Bearer wp_live_...
```

## 2. Endpoints

Replace `https://waypoint.example.com` with your server's address.

| Endpoint | Purpose |
| --- | --- |
| `POST https://waypoint.example.com/mcp` | MCP Streamable HTTP (JSON-RPC 2.0). Stateless: `GET` and `DELETE` return 405. |
| `GET https://waypoint.example.com/.well-known/mcp.json` | Discovery metadata: endpoint, auth type, OpenAPI URL, tools. |
| `GET https://waypoint.example.com/api/openapi.json` | OpenAPI 3.1 spec with a `bearerAuth` security scheme. |

If the server is hosted under a sub-path (`WAYPOINT_BASE_PATH`), prefix each path with it. Set `WAYPOINT_PUBLIC_URL` to the public address if the server sits behind a proxy and the spec should advertise that address.

### MCP tools

Read tools (need `read`):

| Tool | What it does |
| --- | --- |
| `list_boards` | Lists boards you can see |
| `get_board` | Board metadata, lists, cards, labels, members, dependencies |
| `search_cards` | Text search, optionally within one board |
| `get_card` | Full card: description, checklists, comments, attachments, dependencies |
| `list_dependencies` | Timeline/Gantt dependencies on a board |
| `list_members` | Workspace members and their ids |

Write tools (need `write`):

| Tool | What it does |
| --- | --- |
| `create_board` | Creates a board |
| `create_list` | Adds a list to a board |
| `create_card` | Creates a card with description, dates, progress, milestone, labels, assignees |
| `update_card` | Updates title, description, dates, progress, milestone, archived state |
| `move_card` | Moves a card to a list and position |
| `archive_card` | Archives a card |
| `add_comment` | Comments on a card |
| `add_checklist_item` | Adds a checklist item (creates a checklist if needed) |
| `toggle_checklist_item` | Checks or unchecks an item |
| `add_dependency` | Links cards with FS, SS, FF, or SF dependencies |
| `remove_dependency` | Removes a dependency |

### MCP resources

- `waypoint://boards`: JSON list of boards
- `waypoint://board/{boardId}`: full JSON snapshot of one board

## 3. Connect an agent

### Remote MCP (recommended)

Most agents that support remote MCP servers take a URL and headers:

```json
{
  "mcpServers": {
    "waypoint": {
      "url": "https://waypoint.example.com/mcp",
      "headers": { "Authorization": "Bearer wp_live_..." }
    }
  }
}
```

### Stdio MCP bridge

Desktop agents that launch a local process can use the bridge in `bin/waypoint-mcp.mjs`. It speaks MCP over stdio and forwards to your server.

```json
{
  "mcpServers": {
    "waypoint": {
      "command": "node",
      "args": ["/path/to/waypoint/bin/waypoint-mcp.mjs"],
      "env": {
        "WAYPOINT_URL": "https://waypoint.example.com",
        "WAYPOINT_API_TOKEN": "wp_live_..."
      }
    }
  }
}
```

From a clone you can also run `npm run mcp`. If the `waypoint` package is installed from npm, `npx -y waypoint-mcp` works too.

### Grok Bot

Add a custom remote MCP connector with:

- URL: `https://waypoint.example.com/mcp`
- Header: `Authorization: Bearer wp_live_...`

### Gemini

**Gemini CLI**: add the server to `~/.gemini/settings.json`. For remote MCP use `httpUrl`; for the stdio bridge use `command`:

```json
{
  "mcpServers": {
    "waypoint": {
      "httpUrl": "https://waypoint.example.com/mcp",
      "headers": { "Authorization": "Bearer wp_live_..." }
    }
  }
}
```

**Google Agent Development Kit (ADK)**: use an MCP toolset pointed at `https://waypoint.example.com/mcp` with the Bearer header, or an OpenAPI tool built from `https://waypoint.example.com/api/openapi.json` with Bearer authentication. Vertex AI Extensions and other Google tools that import OpenAPI can use the same spec URL.

### Meta Muse

Add a connector using either:

- MCP: `https://waypoint.example.com/mcp` with `Authorization: Bearer wp_live_...`, or
- OpenAPI: import `https://waypoint.example.com/api/openapi.json` and set authentication to Bearer with your token.

### Claude Desktop, Claude Code, and Cursor

**Claude Code**:

```bash
claude mcp add --transport http waypoint https://waypoint.example.com/mcp \
  --header "Authorization: Bearer wp_live_..."
```

**Cursor**: add the remote MCP config above to `~/.cursor/mcp.json` (or the project's `.cursor/mcp.json`).

**Claude Desktop**: if your version supports remote connectors, add the remote MCP URL with the Bearer header. Otherwise use the stdio bridge config above in `claude_desktop_config.json`.

### ChatGPT custom actions

1. Create a custom GPT and open **Configure > Actions > Create new action**.
2. Import the schema from `https://waypoint.example.com/api/openapi.json`.
3. Set authentication to **API Key**, auth type **Bearer**, and paste your `wp_...` token.

The server must be reachable over HTTPS from the internet for ChatGPT to call it.

### Zapier, Make, and n8n

Import `https://waypoint.example.com/api/openapi.json` or call the REST endpoints directly with the Bearer header.

## 4. Try it with curl

```bash
curl -s https://waypoint.example.com/mcp \
  -H "Authorization: Bearer wp_live_..." \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_boards","arguments":{}}}'
```


## 5. Bring your own AI (BYOAI)

Woodstack supports BYOAI in two ways, and in both the AI compute runs on your own AI account:

1. **Agent-driven (sections 1 to 4).** Connect your own Grok Bot, Gemini, Claude, ChatGPT, Meta Muse, or Cursor to Woodstack through MCP or the OpenAPI spec. The agent uses your existing AI subscription, and Woodstack only stores scoped API tokens.
2. **In-app AI Project Builder.** A workspace admin can point the built-in AI Project Builder at the workspace's own provider under **AI Connectors**, **BYOAI Provider**. Woodstack calls that provider directly, so there is no per-seat AI markup and no webhook runner is required.

### Providers

| Provider | Default model | API key | Endpoint |
| --- | --- | --- | --- |
| Google Gemini (`gemini`) | `gemini-2.5-flash` | required, sent as `x-goog-api-key` | `https://generativelanguage.googleapis.com/v1beta` |
| OpenAI (`openai`) | `gpt-4o-mini` | required | `https://api.openai.com/v1` |
| Anthropic (`anthropic`) | `claude-sonnet-4-5` | required | `https://api.anthropic.com/v1` |
| xAI Grok (`xai`) | `grok-3-mini` | required | `https://api.x.ai/v1` |
| Ollama / OpenAI-compatible (`ollama`) | `llama3.2` | optional | base URL, default `http://127.0.0.1:11434/v1` |
| Custom webhook (`webhook`) | n/a | n/a | `WAYPOINT_AI_WEBHOOK_URL` |
| Off (`none`) | n/a | n/a | n/a |

When a direct provider is active, Woodstack asks it for a strict JSON plan (`summary`, `lists` with `cards`, optional `checklist` items and dates, and `dependencies` with FS, SS, FF, or SF types), validates it, and creates the lists, cards, checklists, priority labels, and dependencies on the board in one transaction. Progress and the result appear in the AI Project Builder window as before.

### Settings and security

- Only workspace admins can view or change provider settings, and only from a signed-in session. API tokens are refused on `/api/ai/*`.
- API keys are encrypted with AES-256-GCM before they are stored. The encryption key is derived from `WAYPOINT_ENCRYPTION_KEY`, or from `WAYPOINT_SESSION_SECRET` if that is not set. If neither is set, Woodstack uses a built-in development key and logs a warning, so set `WAYPOINT_ENCRYPTION_KEY` on any real install.
- No endpoint returns a saved key. Settings responses include only `hasApiKey` and a hint with the last 4 characters.
- `GET /api/ai/settings` returns the full sanitized settings to admins and a minimal `{ configured, provider }` status to other signed-in users. `GET /api/ai/status` always returns the minimal status.
- `PUT /api/ai/settings` accepts `provider`, `model`, `baseUrl`, `apiKey`, `clearApiKey`, and `enabled`. Leaving out `apiKey` keeps the saved key.
- `POST /api/ai/settings/test` checks connectivity and authentication and returns `{ ok, provider, model, latencyMs, error? }`. It can test unsaved values passed in the body.

### Environment variables

If no settings have been saved in the UI, these environment variables can configure the provider instead:

| Variable | Purpose |
| --- | --- |
| `WAYPOINT_AI_PROVIDER` | `gemini`, `openai`, `anthropic`, `xai`, `ollama`, `webhook`, or `none` |
| `WAYPOINT_AI_API_KEY` | API key for the provider above |
| `WAYPOINT_AI_MODEL` | Optional model override |
| `WAYPOINT_AI_BASE_URL` | Optional base URL for `ollama` / OpenAI-compatible servers |
| `WAYPOINT_ENCRYPTION_KEY` | Secret used to encrypt saved API keys |

Once an admin saves settings in the UI, the saved settings take precedence over these variables. If neither saved settings nor `WAYPOINT_AI_PROVIDER` exist, the builder keeps using the webhook when `WAYPOINT_AI_WEBHOOK_URL` and `WAYPOINT_AI_WEBHOOK_SECRET` are set.
