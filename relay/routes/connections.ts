import type { IncomingMessage, ServerResponse } from "node:http";
import { verifyGitHubSignature } from "../../src/forge/github-events.ts";
import type { TenantRegistry } from "../../src/tenants/registry.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { TokenProvider } from "../../src/tenants/tokens.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import {
  createConnectionHandlers,
  readWebhookBody,
  type ConnectionHandlerBuilder,
  type ConnectionHandlers,
  type GitHubDelivery,
  type RelayHandler,
} from "../connection-handlers.ts";
import { sendBody, sendText } from "../reply.ts";
import type { RouteHandler } from "./types.ts";

export type ConnectionsRouteDeps = {
  env: NodeJS.ProcessEnv;
  registry: TenantRegistry;
  secrets: SecretStore;
  /** Builds a connection's handler; tests inject a recorder. */
  handlerFor: ConnectionHandlerBuilder;
  now?: () => number;
  /** Token providers per connection; tests inject fakes. */
  tokensFor?: (connection: ForgeConnection) => TokenProvider;
  /**
   * The handler-building seam the hosted entry shares, so a connection reached
   * by either path uses one handler cache and one token provider. Omitted, the
   * group builds its own from the deps above.
   */
  handlers?: ConnectionHandlers;
};

/**
 * Stored connection hooks: `/hooks/gitlab/<connection>` and
 * `/hooks/github/<connection>` go to a handler built for that connection.
 *
 * Its env comes from `connectionEnv` (its host, its tokens from the secret
 * store, its tenant's default runtime), and its webhook token is the
 * connection's. The default connection is served at `/hooks/gitlab` by the
 * main handler, with the process env, so it has no second address.
 *
 * A GitHub connection gets one handler per repository: a GitHub App's tokens
 * are minted per repository, so the group reads the delivery's repository
 * first. It checks the signature before it mints anything, and hands the body
 * on unchanged. `/hooks/github/app` matches the pattern with id `app`: outside
 * hosted mode it finds no connection and answers 404, never falling through.
 */
export function createConnectionsHandler(
  deps: ConnectionsRouteDeps,
): RouteHandler {
  const handlers = deps.handlers ?? createConnectionHandlers(deps);
  const { tokensFor, handlerFor, unavailable, deliver } = handlers;

  const storedConnection = async (
    forge: "gitlab" | "github",
    id: string,
  ): Promise<ForgeConnection | null> => {
    const connection = await deps.registry.connection(id);
    if (!connection || connection.forge !== forge) return null;
    // The default connection is served at `/hooks/gitlab` by the main
    // handler, with the process env; it has no second address.
    if (connection.id === (await deps.registry.connection())?.id) return null;
    return connection;
  };

  const serveGitHub = async (
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    search: string,
  ) => {
    let connection: ForgeConnection | null;
    try {
      connection = await storedConnection("github", id);
    } catch (error) {
      unavailable(res, id, error);
      return;
    }
    if (!connection || req.method !== "POST") {
      sendBody(res, 404, "not found");
      return;
    }
    const raw = await readWebhookBody(req, res);
    if (raw === null) return;
    let secret: string | null;
    try {
      secret = await tokensFor(connection).webhookSecret();
    } catch (error) {
      unavailable(res, id, error);
      return;
    }
    if (
      !verifyGitHubSignature(
        secret ?? "",
        raw,
        String(req.headers["x-hub-signature-256"] ?? ""),
      )
    ) {
      sendText(res, 401, "unauthorized");
      return;
    }
    let payload: GitHubDelivery;
    try {
      payload = JSON.parse(raw) as GitHubDelivery;
    } catch {
      sendBody(res, 400, "body is not JSON");
      return;
    }
    await deliver(req, res, connection, payload, raw, search);
  };

  return async (req, res, url) => {
    const match = /^\/hooks\/(gitlab|github)\/([a-z0-9][a-z0-9-]{0,62})\/?$/.exec(url.pathname);
    if (!match) return false;
    const forge = match[1] as "gitlab" | "github";
    const id = match[2] as string;
    if (forge === "github") {
      await serveGitHub(req, res, id, url.search);
      return true;
    }
    let handler: RelayHandler | null;
    try {
      const connection = await storedConnection("gitlab", id);
      handler = connection ? await handlerFor(connection) : null;
    } catch (error) {
      unavailable(res, id, error);
      return true;
    }
    if (!handler) {
      sendBody(res, 404, "not found");
      return true;
    }
    req.url = `/hooks/gitlab${url.search}`;
    await handler(req, res);
    return true;
  };
}
