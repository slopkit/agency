import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * One route group of the relay. It answers the request and returns `true` when
 * it claims the method and path, or returns `false` so the ordered route list
 * falls through to the next group.
 */
export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) => Promise<boolean>;
