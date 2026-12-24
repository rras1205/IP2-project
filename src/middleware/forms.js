const MAX_BODY_BYTES = 64 * 1024;

export async function readForm(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      const error = new Error("Form submission is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const type = request.headers["content-type"] || "";
  if (!type.startsWith("application/x-www-form-urlencoded")) {
    const error = new Error("Unsupported form content type.");
    error.status = 415;
    throw error;
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}

