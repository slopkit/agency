/**
 * The handler-building seam shared by stored connection hooks and the hosted
 * App's non-installation deliveries: one token provider per connection, a
 * five-minute handler cache keyed by connection and repository, the connection
 * env, the raw webhook body read and the replayed request handed to the built
 * handler. Both callers construct this once, so a connection reached by either
 * path shares its cache, providers and replies.
 *
 * Nothing here imports `relay/server.ts` at runtime: the module is leaf-ward
 * (the env builder, the raw body reader and `relay/reply.ts`), so the routes
 * that build on it never form a module cycle with the router.
 */
import { errorMessage } from "../src/errors.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { verifyGitHubSignature } from "../src/forge/github-events.ts";
import { connectionEnv } from "../src/tenants/connection-env.ts";
import type { TenantRegistry } from "../src/tenants/registry.ts";
import type { SecretStore } from "../src/tenants/secrets.ts";
import { tokenProvider, type TokenProvider } from "../src/tenants/tokens.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";
import { readBody, WEBHOOK_MAX_BODY_BYTES } from "./http-body.ts";
import { ackOnce, sendBody, sendText } from "./reply.ts";
import type { DispatchIntent } from "./dispatch-intents.ts";
import type { RelayDeps } from "./server.ts";

export type RelayHandler = ((
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>) & {
  /** Send again a wake of this handler's that another relay never finished. */
  resume?: (intent: DispatchIntent) => Promise<void>;
};

/** Builds a connection's handler; the router injects one, tests a recorder. */
export type ConnectionHandlerBuilder = (
  env: NodeJS.ProcessEnv,
  deps: RelayDeps,
) => RelayHandler;

const CONNECTION_HANDLER_TTL_MS = 5 * 60 * 1000;

/** The parts of a GitHub delivery the relay reads. */
export type GitHubDelivery = {
  action?: unknown;
  installation?: { id?: unknown; account?: { id?: unknown; login?: unknown } };
  repository?: { full_name?: unknown; owner?: { id?: unknown; login?: unknown } };
  organization?: { id?: unknown; login?: unknown };
};

export type ConnectionHandlerDeps = {
  env: NodeJS.ProcessEnv;
  registry: TenantRegistry;
  secrets: SecretStore;
  handlerFor: ConnectionHandlerBuilder;
  now?: () => number;
  /** Token providers per connection; tests inject fakes. */
  tokensFor?: (connection: ForgeConnection) => TokenProvider;
};

export type ConnectionHandlers = {
  tokensFor: (connection: ForgeConnection) => TokenProvider;
  handlerFor: (
    connection: ForgeConnection,
    repo?: string,
  ) => Promise<RelayHandler>;
  unavailable: (res: ServerResponse, id: string, error: unknown) => void;
  deliver: (
    req: IncomingMessage,
    res: ServerResponse,
    connection: ForgeConnection,
    payload: GitHubDelivery,
    raw: string,
    search: string,
  ) => Promise<void>;
};

/**
 * Read a webhook body up to the relay's limit, answering 413 itself when the
 * body cannot be read. Returns null once it has answered.
 */
export async function readWebhookBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<string | null> {
  try {
    return await readBody(req, WEBHOOK_MAX_BODY_BYTES);
  } catch (error) {
    sendBody(res, 413, errorMessage(error));
    return null;
  }
}

/**
 * Read one signed GitHub delivery, verifying the signature over the raw bytes
 * before parsing. Answers 413, 401 or 400 itself and returns null once it has
 * answered; otherwise hands back the payload and the raw body for replay.
 */
export async function readSignedGitHubDelivery(
  req: IncomingMessage,
  res: ServerResponse,
  secret: string | null,
): Promise<{ payload: GitHubDelivery; raw: string } | null> {
  const raw = await readWebhookBody(req, res);
  if (raw === null) return null;
  if (
    !verifyGitHubSignature(
      secret ?? "",
      raw,
      String(req.headers["x-hub-signature-256"] ?? ""),
    )
  ) {
    sendText(res, 401, "unauthorized");
    return null;
  }
  try {
    return { payload: JSON.parse(raw) as GitHubDelivery, raw };
  } catch {
    sendBody(res, 400, "body is not JSON");
    return null;
  }
}

/**
 * A request whose body was already read, readable again: the same method and
 * headers, `url`, and `raw` as its body.
 */
function replayedRequest(
  req: IncomingMessage,
  raw: string,
  url: string,
): IncomingMessage {
  const body = Readable.from([Buffer.from(raw)]) as Readable & Partial<IncomingMessage>;
  return Object.assign(body, {
    method: req.method,
    headers: req.headers,
    url,
    socket: req.socket,
  }) as unknown as IncomingMessage;
}

export function createConnectionHandlers(
  deps: ConnectionHandlerDeps,
): ConnectionHandlers {
  const now = deps.now ?? Date.now;
  const handlers = new Map<string, { at: number; handler: Promise<RelayHandler> }>();
  // One provider per connection, so a GitHub App's minted tokens are reused
  // across the handlers of its repositories.
  const providers = new Map<string, TokenProvider>();
  const tokensFor = (connection: ForgeConnection): TokenProvider => {
    if (deps.tokensFor) return deps.tokensFor(connection);
    const key = JSON.stringify(connection);
    let provider = providers.get(key);
    if (!provider) {
      provider = tokenProvider(connection, deps.secrets);
      providers.set(key, provider);
    }
    return provider;
  };

  const handlerFor = (
    connection: ForgeConnection,
    repo?: string,
  ): Promise<RelayHandler> => {
    const key = repo ? `${connection.id}\n${repo}` : connection.id;
    const cached = handlers.get(key);
    if (cached && now() - cached.at < CONNECTION_HANDLER_TTL_MS) {
      return cached.handler;
    }
    const pending = (async () => {
      const tenant = await deps.registry.tenantOf(connection);
      const runtime = tenant
        ? await deps.registry.runtime(tenant.id).catch(() => null)
        : null;
      const connectionHandlerEnv = await connectionEnv({
        base: deps.env,
        connection,
        runtime,
        secrets: deps.secrets,
        tokens: tokensFor(connection),
        ...(repo ? { repo } : {}),
      });
      return deps.handlerFor(connectionHandlerEnv, {
        connection,
        transcripts: null,
        issuePipelines: false,
        // The same key finds this handler again when a wake it took is resent.
        intentHandler: key,
      });
    })();
    handlers.set(key, { at: now(), handler: pending });
    pending.catch(() => handlers.delete(key));
    return pending;
  };

  const unavailable = (res: ServerResponse, id: string, error: unknown) => {
    console.error(`relay: connection ${id} unavailable: ${errorMessage(error)}`);
    sendText(res, 503, "connection unavailable");
  };

  /** A verified GitHub delivery, to its repository's handler. */
  const deliver = async (
    req: IncomingMessage,
    res: ServerResponse,
    connection: ForgeConnection,
    payload: GitHubDelivery,
    raw: string,
    search: string,
  ) => {
    const name = payload.repository?.full_name;
    const repo = typeof name === "string" && /^[^/\s]+\/[^/\s]+$/.test(name)
      ? name
      : undefined;
    if (!repo) {
      // Installation and App events name no repository; nothing to wake.
      ackOnce(res);
      return;
    }
    let handler: RelayHandler;
    try {
      handler = await handlerFor(connection, repo);
    } catch (error) {
      unavailable(res, connection.id, error);
      return;
    }
    return handler(replayedRequest(req, raw, `/hooks/github${search}`), res);
  };

  return { tokensFor, handlerFor, unavailable, deliver };
}
