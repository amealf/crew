export class HttpError extends Error {
  constructor(status, message, code = 'BAD_REQUEST', details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function httpError(status, message, code, details = null) {
  return new HttpError(status, message, code, details);
}

export function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, status, message, code = 'ERROR', details = null) {
  const payload = { error: message, code };
  if (details !== null && details !== undefined) payload.details = details;
  sendJson(res, status, payload);
}

export function parseCookies(req) {
  const header = req.headers.cookie;
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { cookies[key] = decodeURIComponent(val); }
    catch { cookies[key] = val; }
  }
  return cookies;
}

export async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw httpError(413, 'Request too large. Send fewer or smaller files.', 'PAYLOAD_TOO_LARGE');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw httpError(400, 'The request body must be a JSON object.', 'INVALID_JSON');
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw httpError(400, 'Invalid JSON in the request body.', 'INVALID_JSON');
  }
}
