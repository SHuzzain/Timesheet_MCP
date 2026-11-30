# Timesheet MCP

MCP server so **Claude**, **ChatGPT**, and **Cursor** can **put timesheet** entries into the Timesheet API.

- **Local:** stdio (`pnpm start`)
- **Hosted (free):** Streamable HTTP on [Render](https://render.com) (`pnpm start:http`)

## Auth model

| Client | How you authenticate |
|--------|----------------------|
| **ChatGPT plugin** | **OAuth** → Timesheet email/password on `/login` |
| **Cursor (remote)** | `Authorization: Bearer <MCP_API_KEY>` + optional `login` tool |
| **Cursor (local stdio)** | `login` tool with email/password |

After ChatGPT OAuth, the employee is already bound — no separate `login` tool needed for put.

## Tools

| Tool | Purpose |
|------|---------|
| `login` | Explicit Timesheet login (Cursor / API-key clients) |
| `logout` | Clear session |
| `whoami` | Current user |
| `list_my_projects` | Resolve `project_id` |
| `list_my_modules` | Resolve `module_id` |
| `get_my_timesheet` | Read month/year |
| `check_holiday` | Weekend / holiday |
| **`put_timesheet`** | **Create a day's timesheet** |
| `update_timesheet` | Update existing day |

## Live host

- Health: https://timesheet-mcp-app.onrender.com/
- MCP: https://timesheet-mcp-app.onrender.com/mcp
- Login (OAuth): https://timesheet-mcp-app.onrender.com/login

## ChatGPT plugin setup

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins) (web; plan must allow custom MCP).
2. **Add** → **Add custom MCP server**.
3. Name: `Timesheet`
4. Server URL: `https://timesheet-mcp-app.onrender.com/mcp`
5. Authentication: **OAuth**
6. Accept warning → create → install plugin.
7. In chat type `@` → select Timesheet → ask to put timesheet.
8. Browser opens Timesheet login — use your **employee** email/password.

## Cursor remote config

See [examples/cursor-remote.json](examples/cursor-remote.json) (Bearer `MCP_API_KEY`).

## Local setup

```bash
git clone https://github.com/SHuzzain/Timesheet_MCP.git
cd Timesheet_MCP
pnpm install
copy .env.example .env
pnpm verify
pnpm start
```

Env (shared; no personal passwords in env for OAuth):

- `TIMESHEET_API_URL`
- `TIMESHEET_BASIC_USER` / `TIMESHEET_BASIC_PASSWORD` (quote `#12345#` in `.env`)
- `TIMESHEET_ENCRYPTION_KEY`
- `MCP_API_KEY` (Cursor Bearer)
- `PUBLIC_BASE_URL` (OAuth issuer; on Render use `https://timesheet-mcp-app.onrender.com`)

## Render deploy

Docker runtime (recommended). Env: [examples/render-env.txt](examples/render-env.txt) plus:

```text
PUBLIC_BASE_URL=https://timesheet-mcp-app.onrender.com
```

Free tier sleeps when idle; OAuth tokens are in-memory and clear on restart — sign in again after wake.

## Docker

```bash
docker build -t timesheet-mcp .
docker run --rm -p 8080:8080 --env-file .env timesheet-mcp
```
