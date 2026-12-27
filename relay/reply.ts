import type { ServerResponse } from "node:http";

/** Extra headers a reply carries beyond its content type. */
export type ReplyHeaders = Record<string, string>;

/**
 * Write a body with exactly the headers the caller names. There is no default
 * `Content-Type`: the unknown-route 404 sends none, while the named helpers
 * below send their own.
 */
export function sendBody(
  res: ServerResponse,
  status: number,
  body: string,
  headers: ReplyHeaders = {},
): void {
  res.writeHead(status, headers).end(body);
}

/**
 * The relay's shared reply helpers.
 *
 * Every route writes the same shapes: JSON with `application/json`, plain text
 * with `text/plain`, HTML with `text/html; charset=utf-8`, and the empty 204
 * ack. Callers that need the console's `no-store` / `nosniff` pair pass it in;
 * relay routes do not gain those headers.
 */
export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: ReplyHeaders = {},
): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers })
    .end(JSON.stringify(body));
}

export function sendText(
  res: ServerResponse,
  status: number,
  body: string,
  headers: ReplyHeaders = {},
): void {
  sendBody(res, status, body, { "Content-Type": "text/plain", ...headers });
}

export function sendHtml(
  res: ServerResponse,
  status: number,
  body: string,
  headers: ReplyHeaders = {},
): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    ...headers,
  }).end(body);
}

/**
 * The one 204 home: writes only when nothing has started the response, so a
 * stage that already acked (or answered with a refusal) never answers twice.
 */
export function ackOnce(res: ServerResponse): void {
  if (!res.headersSent) res.writeHead(204).end();
}
