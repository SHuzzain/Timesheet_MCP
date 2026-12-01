import QRCode from "qrcode";

/**
 * Build a UPI Intent URL for scan-to-pay (any UPI app).
 * @see https://www.npci.org.in/what-we-do/upi/product-overview
 */
export function buildUpiPayUrl({
  vpa,
  name = "Timesheet MCP",
  amount = "",
  note = "Buy me a coffee — Timesheet MCP",
} = {}) {
  const pa = String(vpa || "").trim();
  if (!pa) return "";

  const params = new URLSearchParams();
  params.set("pa", pa);
  params.set("pn", name);
  params.set("cu", "INR");
  if (note) params.set("tn", note);
  const am = String(amount || "").trim();
  if (am && Number(am) > 0) params.set("am", Number(am).toFixed(2));

  return `upi://pay?${params.toString()}`;
}

export async function upiQrDataUrl(upiUrl) {
  if (!upiUrl) return "";
  return QRCode.toDataURL(upiUrl, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 220,
    color: { dark: "#0e1c22", light: "#ffffff" },
  });
}

/**
 * Tip block for /login: prefer UPI QR, fall back to Razorpay link.
 */
export async function buildCoffeeTip(config) {
  const vpa = String(config.upiVpa || "").trim();
  const amount = String(config.upiAmount || "10").trim();
  const name = String(config.upiPayeeName || "Timesheet MCP").trim();
  const coffeeUrl = String(config.coffeeUrl || "").trim();

  if (vpa) {
    const upiUrl = buildUpiPayUrl({ vpa, name, amount, note: "Buy me a coffee" });
    const qrDataUrl = await upiQrDataUrl(upiUrl);
    return {
      mode: "upi",
      vpa,
      amount,
      name,
      upiUrl,
      qrDataUrl,
      coffeeUrl,
    };
  }

  if (coffeeUrl) {
    return { mode: "link", coffeeUrl };
  }

  return null;
}
