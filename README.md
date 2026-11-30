# Timesheet MCP

MCP server so **Claude**, **ChatGPT** (MCP clients), and **Cursor** can **put timesheet** entries into the Timesheet API.

- **Local:** stdio (`pnpm start`)
- **Hosted (free):** Streamable HTTP on [Render](https://render.com) (`pnpm start:http`)

Built for **all employees**: shared server config has only API connection + gateway key. Each user logs in with **their own** email/password via the `login` tool.

## Tools

| Tool | Purpose |
|------|---------|
| `login` | Log in with that user's email/password (**required first**) |
| `logout` | Clear session |
| `whoami` | Current user |
| `list_my_projects` | Resolve `project_id` |
| `list_my_modules` | Resolve `module_id` |
| `get_my_timesheet` | Read month/year |
| `check_holiday` | Weekend / holiday |
| **`put_timesheet`** | **Create a day's timesheet** |
| `update_timesheet` | Update existing day |

## Local setup

```bash
git clone https://github.com/SHuzzain/Timesheet_MCP.git
cd Timesheet_MCP
pnpm install
copy .env.example .env
pnpm verify
pnpm start
```

Shared `.env` (no personal logins):

- `TIMESHEET_API_URL`
- `TIMESHEET_BASIC_USER` / `TIMESHEET_BASIC_PASSWORD` (quote `#12345#` in `.env`)
- `TIMESHEET_ENCRYPTION_KEY`
- `MCP_API_KEY` (required for HTTP host)

Wire local Cursor with [examples/cursor-mcp.json](examples/cursor-mcp.json).

## Host on Render (free)

1. Push this repo to GitHub (already: `SHuzzain/Timesheet_MCP`).
2. [Render](https://dashboard.render.com) → **New → Web Service** → connect the repo.
3. Settings:
   - **Runtime:** Node
   - **Build:** `corepack enable && pnpm install --frozen-lockfile`
   - **Start:** `pnpm start:http`
   - **Plan:** Free
4. Environment variables (see [examples/render-env.txt](examples/render-env.txt)):

   | Key | Example |
   |-----|---------|
   | `TIMESHEET_API_URL` | `https://timesheetuatapi.openwavecomp.net` |
   | `TIMESHEET_BASIC_USER` | `timeSheet` |
   | `TIMESHEET_BASIC_PASSWORD` | `#12345#` |
   | `TIMESHEET_ENCRYPTION_KEY` | `timesheet123` |
   | `MCP_API_KEY` | long random secret |

5. Deploy. Health check: `GET https://YOUR-SERVICE.onrender.com/`  
   MCP endpoint: `https://YOUR-SERVICE.onrender.com/mcp`

### Cursor remote config

Merge [examples/cursor-remote.json](examples/cursor-remote.json):

```json
{
  "mcpServers": {
    "timesheet": {
      "url": "https://YOUR-SERVICE.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_MCP_API_KEY"
      }
    }
  }
}
```

### Free-tier notes

- Render **sleeps** when idle; first request after sleep can take 30–60s.
- In-memory logins clear on sleep/restart — call `login` again.
- Do **not** put personal Timesheet passwords in Render env.

Optional Blueprint: [render.yaml](render.yaml).

## Docker (optional)

```bash
docker build -t timesheet-mcp .
docker run --rm -p 8080:8080 --env-file .env timesheet-mcp
```
