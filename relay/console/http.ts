/**
 * The console's HTTP primitives: the trusted origin, the write-origin check,
 * cookie parsing/formatting, HTML escaping and the console-headed replies.
 * Shared by the console routes (`app.ts`) and the hosted account routes
 * (`hosted-admin.ts`); the reply framing itself stays in `relay/reply.ts`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { sendHtml as replyHtml, sendJson as replyJson } from "../reply.ts";

/** The origin settings a console request is checked against. */
export type ConsoleOriginDeps = {
  publicOrigin: string;
  allowedOrigins?: string;
};

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/\/$/, "").replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  return new RegExp(`^${escaped.replaceAll("\\*", "[a-z0-9-]+")}$`, "i");
}

/**
 * The origin this request is being served from, if we are allowed to trust it.
 *
 * A review app has its own host, and a cookie or redirect pointing at production
 * would strand the person on the wrong site. Only hosts we name are trusted;
 * anything else falls back to the canonical origin, so a forged Host header
 * cannot turn sign-in into an open redirect.
 */
export function requestOrigin(
  req: IncomingMessage,
  deps: ConsoleOriginDeps,
): string {
  const canonical = deps.publicOrigin.replace(/\/$/, "");
  const forwardedHost = String(
    req.headers["x-forwarded-host"] || "",
  ).split(",")[0].trim();
  const host = forwardedHost || String(req.headers.host || "").trim();
  if (!host) return canonical;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]
    .trim() || (canonical.startsWith("https://") ? "https" : "http");
  const candidate = `${proto}://${host}`.replace(/\/$/, "");
  if (candidate === canonical) return canonical;
  const patterns = (deps.allowedOrigins || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const pattern of patterns) {
    if (patternToRegExp(pattern).test(candidate)) return candidate;
  }
  return canonical;
}

/**
 * Whether this request may act on this origin. A safe method needs no check;
 * a write compares its Origin with the trusted origin, or, when the browser
 * sends none, admits only a top-level same-origin navigation (`Sec-Fetch-Site`).
 */
export function originAllowed(
  req: IncomingMessage,
  deps: ConsoleOriginDeps,
): boolean {
  const method = (req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return true;
  const origin = String(req.headers.origin || "");
  const expected = requestOrigin(req, deps);
  if (origin && expected) return origin.replace(/\/$/, "") === expected;
  return String(req.headers["sec-fetch-site"] || "") === "same-origin";
}

export function readCookie(
  req: IncomingMessage,
  name: string,
): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return null;
}

export function cookie(
  name: string,
  value: string,
  options: { maxAge: number; secure?: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAge}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

const CONSOLE_REPLY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  replyJson(res, status, body, CONSOLE_REPLY_HEADERS);
}

export function sendHtml(
  res: ServerResponse,
  statusOrBody: number | string,
  maybeBody?: string,
): void {
  const status = typeof statusOrBody === "number" ? statusOrBody : 200;
  const body = typeof statusOrBody === "number" ? maybeBody ?? "" : statusOrBody;
  replyHtml(res, status, body, CONSOLE_REPLY_HEADERS);
}

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(
    ">",
    "&gt;",
  );
}
