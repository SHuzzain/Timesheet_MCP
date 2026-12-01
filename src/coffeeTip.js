/**
 * Tip options for /login — Razorpay payment links (₹10 / ₹15).
 */
export function buildCoffeeTip(config) {
  const link10 = String(config.coffeeLink10 || "").trim();
  const link15 = String(config.coffeeLink15 || "").trim();
  // Back-compat: single RAZORPAY_PAYMENT_LINK treated as ₹10
  const legacy = String(config.coffeeUrl || "").trim();

  const options = [];
  if (link10) options.push({ amount: 10, url: link10, label: "₹10" });
  else if (legacy) options.push({ amount: 10, url: legacy, label: "₹10" });
  if (link15) options.push({ amount: 15, url: link15, label: "₹15" });

  if (!options.length) return null;
  return { mode: "links", options };
}
