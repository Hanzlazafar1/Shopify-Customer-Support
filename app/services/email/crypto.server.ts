import crypto from "node:crypto";

function getKey(): Buffer {
  const raw = process.env.EMAIL_ENCRYPTION_KEY;
  if (!raw) throw new Error("EMAIL_ENCRYPTION_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("EMAIL_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  }
  return key;
}

/** AES-256-GCM. Output format: iv.tag.ciphertext (sab base64). */
export function encryptJson(data: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const enc = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString("base64")).join(".");
}

export function decryptJson<T>(payload: string): T {
  const parts = payload.split(".").map((p) => Buffer.from(p, "base64"));
  const [iv, tag, enc] = parts;
  if (parts.length !== 3 || !iv || !tag || !enc) {
    throw new Error("Invalid encrypted payload");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
  return JSON.parse(dec.toString("utf8")) as T;
}
