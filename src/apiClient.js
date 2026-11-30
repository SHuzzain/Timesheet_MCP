import { config } from "./config.js";
import { decryptData } from "./crypto.js";

function basicAuthHeader() {
  const token = Buffer.from(
    `${config.basicUser}:${config.basicPassword}`,
  ).toString("base64");
  return `Basic ${token}`;
}

/**
 * POST JSON to Timesheet API and decrypt the AES-encrypted body.
 */
export async function apiPost(path, body = {}) {
  const url = `${config.apiUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: basicAuthHeader(),
    },
    body: JSON.stringify(body),
  });

  const rawText = await response.text();
  let payload;
  try {
    const maybeJson = JSON.parse(rawText);
    // UAT/prod may return plain JSON; older envs return AES ciphertext string.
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
    throw err;
  }

  return payload;
}
