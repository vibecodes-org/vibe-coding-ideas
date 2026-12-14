import { createHash, randomBytes } from "node:crypto";

export const CONNECT_CODE_TTL_MS = 10 * 60 * 1000;

/** 32 random bytes as 43 URL-safe characters. */
export function generateConnectCode(): string {
  return randomBytes(32).toString("base64url");
}

/** Only this hash is stored, never the code. */
export function hashConnectCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

const CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;
export function looksLikeConnectCode(s: string): boolean {
  return CODE_SHAPE.test(s);
}
