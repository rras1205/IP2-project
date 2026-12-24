import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hashPassword,
  newCsrfToken,
  newSessionId,
  verifyPassword,
} from "../src/security.js";

test("password hashes verify the original password and reject incorrect passwords", () => {
  const password = "correct horse battery staple";
  const firstHash = hashPassword(password);
  const secondHash = hashPassword(password);
  const digestStart = firstHash.indexOf(".") + 1;
  const changedDigestCharacter = firstHash[digestStart] === "0" ? "1" : "0";
  const tamperedHash =
    firstHash.slice(0, digestStart) +
    changedDigestCharacter +
    firstHash.slice(digestStart + 1);

  assert.match(firstHash, /^[A-Za-z0-9_-]{22}\.[a-f0-9]{128}$/);
  assert.notEqual(firstHash, secondHash, "hashes use independently generated salts");
  assert.equal(verifyPassword(password, firstHash), true);
  assert.equal(verifyPassword("incorrect password", firstHash), false);
  assert.equal(verifyPassword(password, tamperedHash), false);
  assert.equal(verifyPassword(password, "malformed-hash"), false);
});

test("session IDs and CSRF tokens are unique and have the expected format", () => {
  const sessionIds = Array.from({ length: 100 }, newSessionId);
  const csrfTokens = Array.from({ length: 100 }, newCsrfToken);

  assert.equal(new Set(sessionIds).size, sessionIds.length);
  assert.equal(new Set(csrfTokens).size, csrfTokens.length);
  assert.ok(sessionIds.every((id) => /^[a-f0-9]{64}$/.test(id)));
  assert.ok(csrfTokens.every((token) => /^[a-f0-9]{48}$/.test(token)));
});
