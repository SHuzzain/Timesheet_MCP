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
| `login` | Browser login URL or email/password (call first); returns version + refresh_hint |
| `logout` | Clear session |
| `whoami` | Current user |
| `list_my_projects` | Resolve `project_id` |
| `list_my_modules` | Resolve `module_id` |
| `get_my_timesheet` | Read month/year |
| `get_my_task_style` | Recent task lines + slang/style for drafting |
| `mcp_info` | Server version, tool list, whats_new, refresh instructions |
| `check_ready` | Preflight after login (session + style + next_step) |
| `check_holiday` | Weekend / holiday |
| `prepare_timesheet_put` | Preflight: resolve `timesheet_id`, validate entries, soft `schedule_warnings` |
| **`put_timesheet`** | **Upsert a day**, then re-get and return `verified` + mismatches |
| `update_timesheet_entry` | Patch one row by `entry_index` (safer single-task edit) |
| `update_timesheet` | Full-day replace by id — prefer `put_timesheet` / `update_timesheet_entry` |

**Write guards (MCP):** today or past (Asia/Kolkata) only; reject locked / approved / billed; owned id only; no overlapping entries or over 24h; project/module must belong to the user. Soft `schedule_warnings` for gaps / expected hours.

**Write flow:** `login` → `prepare_timesheet_put` → `put_timesheet` (optional id). Trust the day only when `verified: true`. Single-task tweak: `update_timesheet_entry`. On fetch failed: wake health URL, retry prepare → put once (no duplicate create).

**Style flow:** `login` → `check_ready` / `get_my_task_style` → draft in the user's slang → confirm → prepare → put.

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
7. In chat type `@` → Timesheet → ask it to **login** → open the **login_url** in a browser and sign in there (do not paste the password in chat) → **prepare_timesheet_put** → **put_timesheet** with the returned id.

### After an MCP update

ChatGPT caches the plugin tool list. After a deploy with new tools:

1. **Plugins → Timesheet → Refresh** (or remove and re-add the plugin).
2. Start a **new chat** and `@Timesheet` again.
3. Confirm tools like `prepare_timesheet_put`, `update_timesheet_entry`, `get_my_task_style`, `mcp_info`, and `check_ready` are available before putting timesheet.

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
