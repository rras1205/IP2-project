const MAX_BODY_BYTES = 64 * 1024;
const MAX_MULTIPART_BODY_BYTES = 12 * 1024 * 1024 + 64 * 1024;

async function readBody(request, maximumBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximumBytes) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readForm(request) {
  const body = await readBody(request, MAX_BODY_BYTES);
  const type = request.headers["content-type"] || "";
  if (!type.startsWith("application/x-www-form-urlencoded")) {
    const error = new Error("Unsupported form content type.");
    error.status = 415;
    throw error;
  }
  return Object.fromEntries(new URLSearchParams(body.toString("utf8")));
}

export async function readTriageRequest(request) {
  const contentType = request.headers["content-type"] || "";
  if (contentType.startsWith("multipart/form-data")) {
    const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)?.slice(1).find(Boolean)?.trim();
    if (!boundary || boundary.length > 200) {
      const error = new Error("The multipart upload boundary is invalid.");
      error.status = 400;
      throw error;
    }
    return parseMultipart(await readBody(request, MAX_MULTIPART_BODY_BYTES), boundary);
  }
  if (contentType.startsWith("text/plain")) {
    return {
      _csrf: request.headers["x-csrf-token"] || "",
      transcript: (await readBody(request, MAX_BODY_BYTES)).toString("utf8"),
    };
  }
  if (contentType.startsWith("application/x-www-form-urlencoded")) {
    return Object.fromEntries(
      new URLSearchParams((await readBody(request, MAX_BODY_BYTES)).toString("utf8")),
    );
  }
  const error = new Error("Use a transcript text field or upload an MP3/WAV audio file.");
  error.status = 415;
  throw error;
}

function parseMultipart(body, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = Object.create(null);
  let position = body.indexOf(delimiter);
  if (position !== 0) {
    const error = new Error("The multipart request is malformed.");
    error.status = 400;
    throw error;
  }

  while (position >= 0) {
    position += delimiter.length;
    if (body.subarray(position, position + 2).equals(Buffer.from("--"))) break;
    if (!body.subarray(position, position + 2).equals(Buffer.from("\r\n"))) {
      const error = new Error("The multipart request is malformed.");
      error.status = 400;
      throw error;
    }
    position += 2;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), position);
    if (headerEnd < 0 || headerEnd - position > 16 * 1024) {
      const error = new Error("The multipart request headers are invalid.");
      error.status = 400;
      throw error;
    }
    const headers = body.subarray(position, headerEnd).toString("latin1");
    const disposition = headers.match(/^content-disposition:\s*form-data;[^\r\n]*$/im)?.[0] || "";
    const name = disposition.match(/\bname="([^"]*)"/i)?.[1];
    if (!name || Object.hasOwn(fields, name)) {
      const error = new Error("The multipart request contains a missing or duplicate field.");
      error.status = 400;
      throw error;
    }
    const contentStart = headerEnd + 4;
    const nextBoundary = body.indexOf(Buffer.from(`\r\n--${boundary}`), contentStart);
    if (nextBoundary < 0) {
      const error = new Error("The multipart request is incomplete.");
      error.status = 400;
      throw error;
    }
    const value = body.subarray(contentStart, nextBoundary);
    const filename = disposition.match(/\bfilename="([^"]*)"/i)?.[1];
    if (filename !== undefined) {
      const contentType = headers.match(/^content-type:\s*([^\r\n]+)/im)?.[1]?.trim() || "application/octet-stream";
      fields[name] = { filename, contentType, buffer: value };
    } else {
      fields[name] = value.toString("utf8");
    }
    position = nextBoundary + 2;
  }

  return fields;
}

