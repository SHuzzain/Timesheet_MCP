# Timesheet MCP

MCP server so **Claude Desktop**, **ChatGPT** (MCP-capable clients), **Cursor**, and other agents can **put timesheet** entries into your existing Timesheet backend.

Built for **all employees**: shared MCP config has only API connection settings. Each user logs in with **their own** email/password via the `login` tool.

## What it does

| Tool | Purpose |
|------|---------|
| `login` | Log in with that user's email/password (**required first**) |
| `logout` | Clear session so another user can log in |
| `whoami` | Show current MCP session user |
| `list_my_projects` | Resolve `project_id` |
| `list_my_modules` | Resolve `module_id` for a project |
| `get_my_timesheet` | Read month/year logs |
| `check_holiday` | Weekend / public holiday check |
| **`put_timesheet`** | **Create a day's timesheet** |
| `update_timesheet` | Update an existing day's timesheet |

Typical agent flow:

1. Ask user for Timesheet email/password → `login`
2. `list_my_projects` → pick project
3. `list_my_modules` → pick module
4. `put_timesheet` with date + entries (`start_time` / `end_time` as `HH:mm`)

## Setup

```bash
cd D:\git-clone\time\Timesheet_MCP
pnpm install
copy .env.example .env
```

Shared `.env` (no personal logins):

- `TIMESHEET_API_URL` — backend URL (e.g. `http://localhost:3004`)
- `TIMESHEET_BASIC_USER` / `TIMESHEET_BASIC_PASSWORD` — API Basic Auth (same as frontend)
- `TIMESHEET_ENCRYPTION_KEY` — response decrypt key (same as frontend)

```bash
pnpm verify
pnpm smoke -- you@example.com your-password
```

Install with **pnpm**. MCP clients spawn `node src/index.js` (see examples).

## Connect to Cursor / Claude

Merge [examples/cursor-mcp.json](examples/cursor-mcp.json) or [examples/claude-desktop.json](examples/claude-desktop.json), fix the absolute path + API env, restart the client.

Then tell the agent:

> Log in to Timesheet as me@company.com / mypassword, then put timesheet for today…

## Notes

- One shared MCP for everyone; identity comes from `login`, not from env.
- Same API rules as the web app (locks, duplicates, approvals).
- Do not commit `.env`.
