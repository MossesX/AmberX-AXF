// HTTP plumbing shared by the router, the routes and the static handler.
// No dependencies beyond Node.

export class HttpError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code machine-readable code, e.g. 'not_found'
   * @param {string} message safe to show to the client
   * @param {object} [extra] merged into the error body (e.g. { errors: [...] })
   */
  constructor(status, code, message, extra) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const httpError = (status, code, message, extra) => new HttpError(status, code, message, extra);

export const JSON_TYPE = 'application/json; charset=utf-8';

export const errorBody = (code, message, extra) => ({ error: { code, message, ...(extra || {}) } });

export const isPlainObject = (v) => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Statuses for error codes thrown by the store, the action registry and plugins. */
export const STATUS_BY_CODE = Object.freeze({
  invalid_params: 400, invalid_patch: 400, invalid_path: 400, invalid_body: 400, invalid_id: 400, invalid_user: 400,
  unauthorized: 401, forbidden: 403,
  not_found: 404, unknown_action: 404,
  conflict: 409, action_disabled: 409, project_limit: 409,
  too_large: 413, invalid_project: 422,
});

/** Turn anything thrown into `{ status, body }` without leaking internals. */
export function toErrorResponse(error) {
  if (error instanceof HttpError) return { status: error.status, body: errorBody(error.code, error.message, error.extra) };
  const code = typeof error?.code === 'string' ? error.code : undefined;
  const status = Number.isInteger(error?.status) ? error.status : STATUS_BY_CODE[code];
  if (status && status >= 400 && status < 500) {
    const extra = Array.isArray(error.errors) ? { errors: error.errors } : undefined;
    return { status, body: errorBody(code || 'bad_request', String(error.message || 'Bad request'), extra) };
  }
  return { status: 500, body: errorBody('internal_error', 'The server could not handle this request') };
}

/**
 * Read a JSON request body. Empty bodies resolve to undefined.
 * Rejects with 413 past `limit` bytes, 415 for a non-JSON content type and 400 for bad JSON.
 */
export function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      return reject(httpError(413, 'too_large', 'Request body is too large'));
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        finish(reject, httpError(413, 'too_large', 'Request body is too large'));
        req.resume();
      } else chunks.push(chunk);
    });
    req.on('error', (e) => finish(reject, e));
    req.on('aborted', () => finish(reject, httpError(400, 'invalid_body', 'Request was aborted')));
    req.on('end', () => {
      if (size === 0) return finish(resolve, undefined);
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json' && !type.endsWith('+json')) {
        return finish(reject, httpError(415, 'unsupported_media_type', 'Send the body as application/json'));
      }
      try {
        finish(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        finish(reject, httpError(400, 'invalid_body', 'Request body must be valid JSON'));
      }
    });
  });
}

/** Write a `{ status, headers, body }` response. Objects and arrays go out as JSON. */
export function send(res, { status = 200, headers = {}, body } = {}, { head = false } = {}) {
  if (res.headersSent) return res.end();
  res.statusCode = status;
  let payload = body;
  if (body !== undefined && body !== null && typeof body !== 'string' && !(body instanceof Uint8Array)) {
    payload = JSON.stringify(body);
    if (!hasHeader(headers, 'content-type')) res.setHeader('content-type', JSON_TYPE);
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) res.setHeader(name, value);
  }
  if (payload === undefined || payload === null) return res.end();
  res.setHeader('content-length', Buffer.byteLength(payload));
  return res.end(head ? undefined : payload);
}

const hasHeader = (headers, name) => Object.keys(headers).some((k) => k.toLowerCase() === name);
