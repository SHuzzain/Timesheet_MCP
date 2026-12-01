/**
 * Browser sign-in for Timesheet MCP (password never goes through ChatGPT).
 * @param tip from buildCoffeeTip — UPI QR and/or Razorpay link
 */
export function renderLoginPage({
  error = "",
  pending = "",
  success = false,
  tip = null,
} = {}) {
  const coffee = renderCoffeeTip(tip);

  if (success) {
    return layout({
      title: "Signed in — Timesheet MCP",
      body: `
        <div class="panel success-panel">
          <p class="brand">Timesheet</p>
          <h1>You're in</h1>
          <p class="lede">Close this tab and return to ChatGPT. Ask it to list projects or put today's timesheet — it already has your session.</p>
          <div class="pulse" aria-hidden="true"></div>
          ${coffee}
        </div>
      `,
    });
  }

  const errHtml = error
    ? `<div class="error" role="alert">${escapeHtml(error)}</div>`
    : "";

  const formDisabled = !pending
    ? `<p class="hint">This login link is missing or expired. Ask ChatGPT to call <strong>login</strong> again, then open the new link.</p>`
    : `
      <form method="POST" action="/login" autocomplete="on">
        <input type="hidden" name="pending" value="${escapeHtml(pending)}" />
        <label for="email">Work email</label>
        <input id="email" name="email" type="email" required autocomplete="username"
          placeholder="you@company.com" />
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required autocomplete="current-password"
          placeholder="••••••••" />
        <button type="submit">Sign in securely</button>
      </form>
    `;

  return layout({
    title: "Timesheet MCP — Sign in",
    body: `
      <div class="shell">
        <aside class="story" aria-hidden="true">
          <p class="brand">Timesheet</p>
          <h1>Log hours.<br/>Not passwords<br/>in chat.</h1>
          <p class="lede">Sign in here so ChatGPT can put your day without ever seeing your password.</p>
          <ul class="ticks">
            <li>Browser-only credentials</li>
            <li>Session stays with the MCP</li>
            <li>India wall-clock times</li>
          </ul>
        </aside>
        <div class="panel">
          <p class="brand mobile-brand">Timesheet</p>
          <h2>Sign in</h2>
          <p class="sub">Use your Timesheet employee email and password.</p>
          ${errHtml}
          ${formDisabled}
          ${coffee}
        </div>
      </div>
    `,
  });
}

function layout({ title, body }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --ink: #0e1c22;
      --ink-soft: #1a3038;
      --fog: #d7e2e6;
      --paper: #f3f7f8;
      --line: rgba(14, 28, 34, 0.12);
      --accent: #1f6f78;
      --accent-hot: #258a94;
      --coffee: #9a5b2f;
      --coffee-bg: #f6ebe1;
      --danger: #9b1c1c;
      --danger-bg: #fde8e8;
      --radius: 18px;
      --font: "Outfit", system-ui, sans-serif;
      --mono: "IBM Plex Mono", ui-monospace, monospace;
    }

    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: var(--font);
      color: var(--ink);
      background:
        radial-gradient(1200px 600px at 10% -10%, #cfe8ec 0%, transparent 55%),
        radial-gradient(900px 500px at 100% 0%, #ead7c4 0%, transparent 50%),
        linear-gradient(165deg, #e8eef0 0%, var(--paper) 45%, #e4ecee 100%);
      display: grid;
      place-items: center;
      padding: 1.5rem;
    }

    body::before {
      content: "";
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: 0.35;
      background-image:
        linear-gradient(var(--line) 1px, transparent 1px),
        linear-gradient(90deg, var(--line) 1px, transparent 1px);
      background-size: 48px 48px;
      mask-image: radial-gradient(ellipse at center, #000 20%, transparent 75%);
    }

    .shell {
      position: relative;
      width: min(920px, 100%);
      display: grid;
      grid-template-columns: 1.05fr 0.95fr;
      gap: 0;
      border-radius: calc(var(--radius) + 4px);
      overflow: hidden;
      background: rgba(255,255,255,0.72);
      border: 1px solid rgba(14,28,34,0.08);
      box-shadow:
        0 1px 0 rgba(255,255,255,0.7) inset,
        0 30px 80px rgba(14, 28, 34, 0.12);
      animation: rise 0.55s ease-out both;
    }

    @keyframes rise {
      from { opacity: 0; transform: translateY(14px); }
      to { opacity: 1; transform: none; }
    }

    .story {
      padding: 2.75rem 2.5rem;
      background:
        linear-gradient(160deg, var(--ink) 0%, var(--ink-soft) 100%);
      color: #e8f1f3;
      position: relative;
      overflow: hidden;
    }
    .story::after {
      content: "09:30\\A 18:00";
      white-space: pre;
      position: absolute;
      right: -0.2rem;
      bottom: -0.4rem;
      font-family: var(--mono);
      font-size: clamp(3.5rem, 8vw, 5.5rem);
      font-weight: 500;
      letter-spacing: -0.04em;
      line-height: 0.9;
      color: rgba(255,255,255,0.06);
      pointer-events: none;
    }

    .brand {
      font-family: var(--font);
      font-weight: 700;
      font-size: 1.35rem;
      letter-spacing: -0.03em;
      margin: 0 0 1.75rem;
    }
    .mobile-brand { display: none; }

    .story h1 {
      font-size: clamp(2rem, 4vw, 2.65rem);
      line-height: 1.08;
      letter-spacing: -0.04em;
      font-weight: 700;
      margin: 0 0 1rem;
    }
    .lede {
      margin: 0;
      max-width: 28ch;
      color: rgba(232, 241, 243, 0.78);
      font-size: 1.05rem;
      line-height: 1.45;
    }
    .ticks {
      list-style: none;
      padding: 0;
      margin: 2rem 0 0;
      display: grid;
      gap: 0.55rem;
      font-size: 0.92rem;
      color: rgba(232, 241, 243, 0.7);
      font-family: var(--mono);
    }
    .ticks li::before {
      content: "▸ ";
      color: #7ec8cf;
    }

    .panel {
      padding: 2.5rem 2.25rem;
      background: #fff;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }
    .panel h2 {
      margin: 0 0 0.35rem;
      font-size: 1.55rem;
      letter-spacing: -0.03em;
    }
    .sub {
      margin: 0 0 1.35rem;
      color: #5a6f76;
      font-size: 0.98rem;
      line-height: 1.4;
    }

    label {
      display: block;
      font-size: 0.82rem;
      font-weight: 500;
      color: #3d5259;
      margin: 0.85rem 0 0.35rem;
    }
    input {
      width: 100%;
      padding: 0.78rem 0.9rem;
      border: 1px solid #c9d6db;
      border-radius: 12px;
      font: inherit;
      font-size: 1rem;
      background: #fafcfd;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    input:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(31, 111, 120, 0.18);
      background: #fff;
    }
    button[type="submit"] {
      margin-top: 1.35rem;
      width: 100%;
      border: 0;
      border-radius: 12px;
      padding: 0.9rem 1rem;
      background: linear-gradient(180deg, var(--accent-hot), var(--accent));
      color: #fff;
      font: inherit;
      font-weight: 600;
      font-size: 1rem;
      cursor: pointer;
      box-shadow: 0 10px 24px rgba(31, 111, 120, 0.28);
      transition: transform 0.15s ease, filter 0.15s;
    }
    button[type="submit"]:hover {
      filter: brightness(1.05);
      transform: translateY(-1px);
    }
    button[type="submit"]:active { transform: none; }

    .error {
      background: var(--danger-bg);
      color: var(--danger);
      border: 1px solid rgba(155, 28, 28, 0.2);
      border-radius: 12px;
      padding: 0.75rem 0.9rem;
      font-size: 0.92rem;
      margin-bottom: 0.75rem;
      line-height: 1.35;
    }
    .hint {
      color: #5a6f76;
      line-height: 1.45;
      margin: 0;
    }

    .tip {
      margin-top: 1.5rem;
      padding: 1rem;
      border-radius: 14px;
      background: var(--coffee-bg);
      border: 1px solid rgba(154, 91, 47, 0.2);
      align-self: stretch;
    }
    .tip-title {
      margin: 0 0 0.35rem;
      font-weight: 650;
      font-size: 0.95rem;
      color: var(--coffee);
      display: flex;
      align-items: center;
      gap: 0.4rem;
    }
    .tip-meta {
      margin: 0 0 0.75rem;
      font-size: 0.82rem;
      color: rgba(154, 91, 47, 0.85);
      font-family: var(--mono);
    }
    .tip-qr-wrap {
      display: flex;
      gap: 0.85rem;
      align-items: center;
    }
    .tip-qr {
      width: 132px;
      height: 132px;
      border-radius: 10px;
      background: #fff;
      padding: 6px;
      border: 1px solid rgba(154, 91, 47, 0.18);
    }
    .tip-copy {
      margin: 0;
      font-size: 0.86rem;
      color: #6b4a32;
      line-height: 1.4;
    }
    .tip-vpa {
      font-family: var(--mono);
      font-size: 0.78rem;
      word-break: break-all;
      color: var(--ink-soft);
    }
    .coffee {
      margin-top: 0.75rem;
      display: inline-flex;
      align-items: center;
      gap: 0.55rem;
      text-decoration: none;
      color: var(--coffee);
      background: #fff;
      border: 1px solid rgba(154, 91, 47, 0.22);
      border-radius: 999px;
      padding: 0.5rem 0.9rem 0.5rem 0.7rem;
      font-weight: 600;
      font-size: 0.88rem;
      transition: transform 0.15s ease, box-shadow 0.15s;
    }
    .tip > .coffee:first-child { margin-top: 0; }
    .coffee:hover {
      transform: translateY(-1px);
      box-shadow: 0 8px 20px rgba(154, 91, 47, 0.15);
    }
    .coffee-icon { font-size: 1.05rem; }
    .coffee-via {
      font-family: var(--mono);
      font-size: 0.68rem;
      font-weight: 500;
      letter-spacing: 0.02em;
      color: rgba(154, 91, 47, 0.7);
      margin-left: 0.15rem;
      padding-left: 0.55rem;
      border-left: 1px solid rgba(154, 91, 47, 0.25);
    }

    .success-panel {
      width: min(440px, 100%);
      border-radius: var(--radius);
      padding: 2.5rem 2.25rem;
      background: #fff;
      border: 1px solid rgba(14,28,34,0.08);
      box-shadow: 0 30px 80px rgba(14, 28, 34, 0.12);
      animation: rise 0.55s ease-out both;
      position: relative;
      overflow: hidden;
    }
    .success-panel h1 {
      margin: 0 0 0.65rem;
      font-size: 2rem;
      letter-spacing: -0.04em;
      color: var(--accent);
    }
    .success-panel .lede {
      color: #5a6f76;
      max-width: none;
      margin-bottom: 0.5rem;
    }
    .pulse {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--accent);
      margin: 1.25rem 0 0.25rem;
      box-shadow: 0 0 0 0 rgba(31, 111, 120, 0.45);
      animation: ping 1.6s ease-out infinite;
    }
    @keyframes ping {
      0% { box-shadow: 0 0 0 0 rgba(31, 111, 120, 0.45); }
      70% { box-shadow: 0 0 0 14px rgba(31, 111, 120, 0); }
      100% { box-shadow: 0 0 0 0 rgba(31, 111, 120, 0); }
    }

    @media (max-width: 760px) {
      .shell { grid-template-columns: 1fr; }
      .story { display: none; }
      .mobile-brand { display: block; margin-bottom: 1rem; }
      .panel { padding: 1.75rem 1.35rem; }
    }

    @media (prefers-reduced-motion: reduce) {
      .shell, .success-panel, .pulse { animation: none; }
      button[type="submit"], .coffee { transition: none; }
    }
  </style>
</head>
<body>
  ${body}
</body>
</html>`;
}

function renderCoffeeTip(tip) {
  if (!tip) return "";

  if (tip.mode === "upi" && tip.qrDataUrl) {
    const amountLabel = tip.amount ? `₹${escapeHtml(String(tip.amount))}` : "Any amount";
    const link = tip.coffeeUrl
      ? `<a class="coffee" href="${escapeHtml(tip.coffeeUrl)}" target="_blank" rel="noopener noreferrer">
           <span class="coffee-icon" aria-hidden="true">☕</span>
           <span>Or pay via Razorpay</span>
         </a>`
      : "";
    const payOnPhone = tip.upiUrl
      ? `<a class="coffee" href="${escapeHtml(tip.upiUrl)}">
           <span class="coffee-icon" aria-hidden="true">📱</span>
           <span>Open UPI app</span>
         </a>`
      : "";

    return `
      <div class="tip">
        <p class="tip-title"><span aria-hidden="true">☕</span> Buy me a coffee</p>
        <p class="tip-meta">${amountLabel} · Scan with GPay / PhonePe / Paytm</p>
        <div class="tip-qr-wrap">
          <img class="tip-qr" src="${escapeHtml(tip.qrDataUrl)}" width="132" height="132" alt="UPI QR code" />
          <div>
            <p class="tip-copy">Straight UPI — no contact form. Point any UPI app at the QR.</p>
            <p class="tip-vpa">${escapeHtml(tip.vpa)}</p>
            ${payOnPhone}
            ${link}
          </div>
        </div>
      </div>
    `;
  }

  if (tip.coffeeUrl || tip.mode === "link") {
    const url = tip.coffeeUrl;
    return `
      <div class="tip">
        <a class="coffee" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
          <span class="coffee-icon" aria-hidden="true">☕</span>
          <span>Buy me a coffee</span>
          <span class="coffee-via">Razorpay</span>
        </a>
      </div>
    `;
  }

  return "";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
