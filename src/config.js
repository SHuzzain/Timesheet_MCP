import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

function required(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required env: ${name}`);
  }
  return value;
}

export const config = {
  apiUrl: required(
    "TIMESHEET_API_URL",
    "https://timesheetuatapi.openwavecomp.net",
  ).replace(/\/$/, ""),
  basicUser: required("TIMESHEET_BASIC_USER", "timeSheet"),
  basicPassword: required("TIMESHEET_BASIC_PASSWORD", "#12345#"),
  encryptionKey: required("TIMESHEET_ENCRYPTION_KEY", "timesheet123"),
  mcpApiKey: process.env.MCP_API_KEY || "",
  publicBaseUrl: (
    process.env.PUBLIC_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    "http://localhost:8080"
  ).replace(/\/$/, ""),
  /** Legacy single Razorpay link (used as ₹10 if COFFEE_LINK_10 unset) */
  coffeeUrl: (
    process.env.RAZORPAY_PAYMENT_LINK ||
    process.env.BUY_ME_COFFEE_URL ||
    ""
  ).trim(),
  /** Razorpay Payment Links for Buy me a coffee */
  coffeeLink10: (
    process.env.COFFEE_LINK_10 ||
    process.env.RAZORPAY_PAYMENT_LINK_10 ||
    ""
  ).trim(),
  coffeeLink15: (
    process.env.COFFEE_LINK_15 ||
    process.env.RAZORPAY_PAYMENT_LINK_15 ||
    ""
  ).trim(),
};
