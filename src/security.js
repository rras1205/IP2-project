import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 64;

export function hashPassword(password) {
  const salt = randomBytes(16).toString("base64url");
  const digest = scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return `${salt}.${digest}`;
}

export function verifyPassword(password, encodedHash) {
  const separator = encodedHash.indexOf(".");
  if (separator < 1) return false;

  const salt = encodedHash.slice(0, separator);
  const expected = Buffer.from(encodedHash.slice(separator + 1), "hex");
  const actual = scryptSync(password, salt, KEY_LENGTH);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function newSessionId() {
  return randomBytes(32).toString("hex");
}

export function newCsrfToken() {
  return randomBytes(24).toString("hex");
}
