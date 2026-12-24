const builtInSanitizers = Object.freeze({
  trim: (value) => value.trim(),
  stripControlCharacters: (value) =>
    value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ""),
  lowercase: (value) => value.toLowerCase(),
});

function sanitizeValue(rawValue, sanitizerRules = []) {
  let value = typeof rawValue === "string" ? rawValue.trim() : "";
  const rules = Array.isArray(sanitizerRules)
    ? sanitizerRules
    : [sanitizerRules];

  for (const rule of rules) {
    const sanitizer =
      typeof rule === "function" ? rule : builtInSanitizers[rule];
    if (typeof sanitizer !== "function") {
      throw new TypeError(`Unknown sanitizer: ${String(rule)}`);
    }
    value = sanitizer(value);
    if (typeof value !== "string") {
      throw new TypeError("Sanitizers must return a string.");
    }
  }
  return value;
}

function matchesPattern(value, pattern) {
  if (!(pattern instanceof RegExp)) {
    throw new TypeError("The regex validation rule must be a RegExp.");
  }
  pattern.lastIndex = 0;
  const matches = pattern.test(value);
  pattern.lastIndex = 0;
  return matches;
}

export function validate(data, schema) {
  const values = {};
  const errors = [];

  for (const [name, rules] of Object.entries(schema)) {
    const value = sanitizeValue(data[name], rules.sanitize);
    const label = rules.label || name;
    values[name] = value;

    if (rules.required && !value) {
      errors.push(`${label} is required.`);
      continue;
    }
    if (!value) continue;

    if (rules.minLength !== undefined && value.length < rules.minLength) {
      errors.push(`${label} must be at least ${rules.minLength} characters.`);
    }
    if (rules.maxLength !== undefined && value.length > rules.maxLength) {
      errors.push(`${label} must be ${rules.maxLength} characters or fewer.`);
    }
    if (rules.enum && !rules.enum.includes(value)) {
      errors.push(`Select a valid ${label.toLowerCase()}.`);
    }
    if (rules.regex && !matchesPattern(value, rules.regex)) {
      errors.push(rules.regexMessage || `${label} has an invalid format.`);
    }
  }

  return { values, errors };
}

export const sanitizers = builtInSanitizers;
