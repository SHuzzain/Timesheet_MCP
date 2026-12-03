import { config } from "./config.js";
import { decryptData } from "./crypto.js";

const DEFAULT_TIMEOUT_MS = Number(process.env.TIMESHEET_API_TIMEOUT_MS) || 45_000;
const MAX_ATTEMPTS = Number(process.env.TIMESHEET_API_RETRIES) || 3;
const RETRY_BASE_MS = 400;

function basicAuthHeader() {
  const token = Buffer.from(
    `${config.basicUser}:${config.basicPassword}`,
  ).toString("base64");
  return `Basic ${token}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatFetchCause(error) {
  const cause = error?.cause;
  const parts = [
    error?.code,
    cause?.code,
    cause?.errno,
    cause?.syscall,
    cause?.hostname || cause?.address,
    cause?.message,
    error?.message,
  ].filter(Boolean);
  return [...new Set(parts.map(String))].join(" | ") || "unknown network error";
}

function isRetryableNetworkError(error) {
  const msg = String(error?.message || "").toLowerCase();
  const code = String(error?.code || error?.cause?.code || "");
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return true;
  if (msg.includes("fetch failed")) return true;
  if (msg.includes("timeout") || msg.includes("aborted")) return true;
  return [
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ENOTFOUND",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_SOCKET",
  ].includes(code);
}

function isRetryableStatus(status) {
  return status === 502 || status === 503 || status === 504;
}

async function fetchOnce(url, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return response;
  } catch (error) {
    const detail = formatFetchCause(error);
    const err = new Error(`fetch failed for ${path}: ${detail}`);
    err.cause = error?.cause || error;
    err.code = error?.code || error?.cause?.code;
    err.retryable = isRetryableNetworkError(error);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function parseResponse(path, response) {
  const rawText = await response.text();
  let payload;
  try {
    const maybeJson = JSON.parse(rawText);
    if (typeof maybeJson === "string") {
      payload = decryptData(maybeJson, config.encryptionKey);
    } else if (maybeJson && typeof maybeJson === "object") {
      payload = maybeJson;
    } else {
      payload = decryptData(rawText, config.encryptionKey);
    }
  } catch (parseOrDecryptError) {
    try {
      payload = decryptData(rawText, config.encryptionKey);
    } catch {
      const preview = String(rawText).slice(0, 160);
      throw new Error(
        `Bad API response from ${path} (HTTP ${response.status}): ${parseOrDecryptError.message}. Body starts: ${preview}`,
      );
    }
  }

  if (!response.ok) {
    const message =
      payload?.message || `HTTP ${response.status} from ${path}`;
    const err = new Error(message);
    err.payload = payload;
    err.status = response.status;
    err.retryable = isRetryableStatus(response.status);
    throw err;
  }

  return payload;
}

/**
 * POST JSON to Timesheet API and decrypt the AES-encrypted body.
 * Retries transient network / 502–504 failures with backoff.
 */
export async function apiPost(path, body = {}) {
  const url = `${config.apiUrl}${path.startsWith("/") ? path : `/${path}`}`;
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetchOnce(url, path, body);
      try {
        return await parseResponse(path, response);
      } catch (error) {
        lastError = error;
        if (error?.retryable && attempt < MAX_ATTEMPTS) {
          await sleep(RETRY_BASE_MS * attempt);
          continue;
        }
        throw error;
      }
    } catch (error) {
      lastError = error;
      if (error?.retryable && attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_BASE_MS * attempt);
        continue;
      }
      throw error;
    }
  }

  throw lastError || new Error(`fetch failed for ${path}: exhausted retries`);
}
