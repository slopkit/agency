/**
 * A request body the relay will buffer, bounded.
 *
 * Three routes read a body: the GitLab webhook, the operator start form and the
 * nightly re-drive. The two that answer a person cap it, and every one of them
 * pays for the bytes it accepts, so the limit and the `413` shape live here
 * instead of inside the route that happened to need them first.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

/** Largest request body the relay will buffer (a start prompt is 8k chars). */
export const MAX_BODY_BYTES = 64 * 1024;

/**
 * Largest GitLab webhook body the relay will buffer.
 *
 * A merge request event carries the description in `object_attributes` and,
 * when it changed, again in `changes`, so an agent-written description of
 * 20-25 KB already makes a 65-78 KB event. Under the 64 KB cap those events
 * were answered 400 and lost: label edges never dispatched, and a merge never
 * stripped its `status::*` label. The webhook route checks its token before it
 * reads a byte, so only GitLab reaches this limit.
 */
export const WEBHOOK_MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Distinguishes an oversized body from a dropped connection. */
export class BodyTooLarge extends Error {}

/**
 * Read a request body, refusing anything over `limit` (`MAX_BODY_BYTES` unless
 * the route says otherwise).
 *
 * The start route caps its `prompt` field after this, which is too late for the
 * memory the buffered body already used — so the cap belongs here, where the
 * bytes arrive. A `Content-Length` over the limit is refused before reading; a
 * chunked body is counted as it arrives. Both reject, and the caller answers
 * 413 rather than buffering whatever a client sends.
 */
export function readBody(
  req: IncomingMessage,
  limit: number = MAX_BODY_BYTES,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? "");
    if (Number.isFinite(declared) && declared > limit) {
      reject(new BodyTooLarge("body too large"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new BodyTooLarge("body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * The request body, or `null` once a 413 has been sent. A body the relay will
 * not buffer is a refusal, not an empty form: answering the login page again
 * would hide that the client sent 64 KB of something.
 */
export async function bodyOr413(
  req: IncomingMessage,
  res: ServerResponse,
  json: boolean,
): Promise<string | null> {
  try {
    return await readBody(req);
  } catch (error) {
    if (!(error instanceof BodyTooLarge)) return "";
    const body = json
      ? JSON.stringify({ error: "request body too large" })
      : "<!DOCTYPE html><p>request body too large</p>";
    res.writeHead(413, {
      "Content-Type": json ? "application/json" : "text/html; charset=utf-8",
    }).end(body);
    return null;
  }
}

