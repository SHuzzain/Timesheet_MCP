export function renderLoginPage({ error = "", pending = "", success = false } = {}) {
  if (success) {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Timesheet MCP — Signed in</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f4f6f8; margin: 0; min-height: 100vh;
      display: grid; place-items: center; }
    .card { background: #fff; padding: 2rem; width: min(420px, 92vw); border-radius: 12px;
      box-shadow: 0 8px 30px rgba(15,23,42,.08); }
    h1 { font-size: 1.25rem; margin: 0 0 .5rem; color: #0f766e; }
    p { color: #475569; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Signed in</h1>
    <p>You can close this tab and return to ChatGPT. Ask it to list your projects or put timesheet using the same session.</p>
  </div>
</body>
</html>`;
  }

  const errHtml = error
    ? `<p style="color:#b42318;margin:0 0 1rem">${escapeHtml(error)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Timesheet MCP Login</title>
  <style>
    :root { color-scheme: light; }
    body { font-family: system-ui, sans-serif; background: #f4f6f8; margin: 0; min-height: 100vh;
      display: grid; place-items: center; }
    form { background: #fff; padding: 2rem; width: min(420px, 92vw); border-radius: 12px;
      box-shadow: 0 8px 30px rgba(15,23,42,.08); }
    h1 { font-size: 1.25rem; margin: 0 0 .35rem; }
    p.sub { color: #64748b; margin: 0 0 1.25rem; font-size: .95rem; }
    label { display: block; font-size: .85rem; margin: .75rem 0 .35rem; color: #334155; }
    input { width: 100%; box-sizing: border-box; padding: .65rem .75rem; border: 1px solid #cbd5e1;
      border-radius: 8px; font-size: 1rem; }
    button { margin-top: 1.25rem; width: 100%; border: 0; border-radius: 8px; padding: .75rem;
      background: #0f766e; color: #fff; font-weight: 600; font-size: 1rem; cursor: pointer; }
    button:hover { background: #0d9488; }
  </style>
</head>
<body>
  <form method="POST" action="/login">
    <h1>Sign in to Timesheet</h1>
    <p class="sub">Enter your Timesheet email and password here — never in the ChatGPT chat.</p>
    ${errHtml}
    <input type="hidden" name="pending" value="${escapeHtml(pending)}" />
    <label for="email">Email</label>
    <input id="email" name="email" type="email" required autocomplete="username" />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" required autocomplete="current-password" />
    <button type="submit">Continue</button>
  </form>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
