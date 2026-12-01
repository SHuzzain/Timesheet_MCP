# Timesheet MCP

MCP server so **Claude**, **ChatGPT**, and **Cursor** can **put timesheet** entries into the Timesheet API.

- **Local:** stdio (`pnpm start`)
- **Hosted (free):** Streamable HTTP on [Render](https://render.com) (`pnpm start:http`)

## Auth model

The hosted MCP endpoint is **public** (no OAuth / API key on `/mcp`).

| Client | How you authenticate |
|--------|----------------------|
| **ChatGPT plugin** | **No authentication** → call `login` (no args) → open **`login_url`** in browser (password never in chat) |
| **Cursor (remote)** | Connect to `/mcp` → browser `login` or email/password on the tool |
| **Cursor (local stdio)** | `login` tool with email/password |

## Tools

| Tool | Purpose |
|------|---------|
| `login` | Timesheet email/password (call first) |
| `logout` | Clear session |
| `whoami` | Current user |
| `list_my_projects` | Resolve `project_id` |
| `list_my_modules` | Resolve `module_id` |
| `get_my_timesheet` | Read month/year |
| `get_my_task_style` | Recent task lines + slang/style for drafting |
| `check_holiday` | Weekend / holiday |
| **`put_timesheet`** | **Create or update a day's timesheet** |
| `update_timesheet` | Update by timesheet id (optional; put_timesheet upserts) |

## Live host

- Health: https://timesheet-mcp-app.onrender.com/
- MCP: https://timesheet-mcp-app.onrender.com/mcp

## ChatGPT plugin setup

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins) (web; plan must allow custom MCP).
2. **Add** → **Add custom MCP server**.
3. Name: `Timesheet`
4. Server URL: `https://timesheet-mcp-app.onrender.com/mcp`
5. Authentication: **No authentication**
6. Accept warning → create → install plugin.
7. In chat type `@` → Timesheet → ask it to **login** → open the **login_url** in a browser and sign in there (do not paste the password in chat) → then list projects / put timesheet.

## Cursor remote config

See [examples/cursor-remote.json](examples/cursor-remote.json).

## Local setup

```bash
git clone https://github.com/SHuzzain/Timesheet_MCP.git
cd Timesheet_MCP
pnpm install
copy .env.example .env
pnpm verify
pnpm start
```

Env (shared gateway secrets for the Timesheet API — not personal logins):

- `TIMESHEET_API_URL`
- `TIMESHEET_BASIC_USER` / `TIMESHEET_BASIC_PASSWORD` (quote `#12345#` in `.env`)
- `TIMESHEET_ENCRYPTION_KEY`
- `PUBLIC_BASE_URL` (optional; on Render `RENDER_EXTERNAL_URL` is fine)

## Render deploy

Docker runtime (recommended). Env: [examples/render-env.txt](examples/render-env.txt).

Free tier sleeps when idle; after wake, call `login` again in the chat.

## Docker

```bash
docker build -t timesheet-mcp .
docker run --rm -p 8080:8080 --env-file .env timesheet-mcp
```
