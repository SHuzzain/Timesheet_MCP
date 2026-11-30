import CryptoJS from "crypto-js";

export function decryptData(ciphertext, key) {
  if (ciphertext == null) return ciphertext;
  if (typeof ciphertext === "object") return ciphertext;

  const bytes = CryptoJS.AES.decrypt(String(ciphertext), key);
  const utf8 = bytes.toString(CryptoJS.enc.Utf8);
  if (!utf8) {
    throw new Error(
      "Failed to decrypt API response. Check TIMESHEET_ENCRYPTION_KEY.",
    );
  }
  return JSON.parse(utf8);
}
