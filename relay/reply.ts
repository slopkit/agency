import type { ServerResponse } from "node:http";

/** Extra headers a reply carries beyond its content type. */
export type ReplyHeaders = Record<string, string>;

/**
 * Write a JSON reply: `Content-Type: application/json` plus any headers the
 * caller passes. The console passes its no-store / nosniff pair; relay routes
 * pass none and keep the bare content type they sent before.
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

/**
 * Write a plain body with exactly the headers the caller names. There is no
 * default `Content-Type`: `/health` sends `text/plain`, while the unknown-route
 * 404 sends no type at all.
 */
export function sendText(
  res: ServerResponse,
  status: number,
  body: string,
  headers: ReplyHeaders = {},
): void {
  res.writeHead(status, headers).end(body);
}

/**
 * Write an HTML reply with `Content-Type: text/html; charset=utf-8` plus any
 * headers the caller passes.
 */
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
 * Ack a webhook with 204 only when nothing has started the response yet. The
 * guarded call: a stage that runs after an earlier stage may have replied must
 * not write headers a second time.
 */
export function ackOnce(res: ServerResponse): void {
  if (!res.headersSent) res.writeHead(204).end();
}
