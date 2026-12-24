import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizers, validate } from "../src/validator.js";

test("validator sanitizes values and accepts required, enum and regex rules", () => {
  const result = validate(
    {
      title: "  IRIS\u0000 notes  ",
      role: "L3",
      ticket: "IR-42",
    },
    {
      title: {
        label: "Title",
        required: true,
        minLength: 3,
        maxLength: 30,
        sanitize: sanitizers.stripControlCharacters,
      },
      role: { label: "Role", required: true, enum: ["L2", "L3"] },
      ticket: { label: "Ticket", regex: /^[A-Z]{2}-\d{2}$/ },
    },
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.values.title, "IRIS notes");
});

test("validator reports required, minLength, maxLength, enum and regex failures", () => {
  const result = validate(
    {
      name: "x",
      description: "This value is too long",
      role: "Manager",
      code: "bad",
      requiredField: "   ",
    },
    {
      name: { label: "Name", minLength: 2 },
      description: { label: "Description", maxLength: 8 },
      role: { label: "Role", enum: ["L2", "L3"] },
      code: { label: "Code", regex: /^\d+$/ },
      requiredField: { label: "Required field", required: true },
    },
  );

  assert.deepEqual(result.errors, [
    "Name must be at least 2 characters.",
    "Description must be 8 characters or fewer.",
    "Select a valid role.",
    "Code has an invalid format.",
    "Required field is required.",
  ]);
  assert.deepEqual(result.fieldErrors, {
    name: "Name must be at least 2 characters.",
    description: "Description must be 8 characters or fewer.",
    role: "Select a valid role.",
    code: "Code has an invalid format.",
    requiredField: "Required field is required.",
  });
});
