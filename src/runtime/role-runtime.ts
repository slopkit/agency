/**
 * The Rig client one Agency role works its sessions with.
 *
 * A role with a child token (`RIG_TOKEN_<ROLE>`, see `rig-tokens.ts`) creates,
 * reads, resumes and prompts its sessions as that token. What a child token
 * cannot do stays on the administrative token (`RIG_RUNTIME_TOKEN`) when this
 * process holds one:
 *
 *   - **prompt**: `POST /v1/sessions/{id}/acp` is administrative, so a turn goes
 *     over the `/v1/acp` WebSocket (`acp-prompt.ts`). A session the token did
 *     not create (one made before the role had a child token) answers as
 *     unknown there, and is prompted with the administrative token instead.
 *   - **getByName / resume**: a child token sees only its own sessions; a name
 *     it cannot see is looked up, and an id it cannot resume is resumed, with
 *     the administrative token. Without one, the session is absent.
 *   - **list / delete**: always administrative. `DELETE /v1/sessions/{id}` has
 *     no child-token equivalent (`session/close` only stops, and a wiped MR
 *     must start cold), and a listing that feeds a delete has to see every
 *     session, the ones made before the migration included. A delete without
 *     the administrative token throws.
 *
 * A role without a child token gets `RuntimeClient.fromEnv` unchanged: the
 * administrative token for everything, as before.
 */
import {
  RuntimeClient,
  RuntimeHttpError,
  type CreateSessionInput,
  type RuntimeSession,
} from "@slopkit/runtime-client";
import {
  acpPrompt,
  isUnknownSessionError,
  type AcpSocketFactory,
} from "./acp-prompt.ts";
import { roleRigToken, roleRigTokenVar } from "./rig-tokens.ts";

export type RoleRuntimeClient = {
  getByName(name: string): Promise<RuntimeSession | null>;
  list(): Promise<RuntimeSession[]>;
  create(input: CreateSessionInput): Promise<RuntimeSession>;
  prompt(session: { id: string }, prompt: string): Promise<unknown>;
  resume(id: string): Promise<RuntimeSession>;
  delete(id: string): Promise<void>;
};

export type RoleRuntimeOptions = {
  fetch?: typeof fetch;
  socket?: AcpSocketFactory;
};

/** The administrative client, or null when this process holds no admin token. */
export function adminRuntimeClient(
  env: NodeJS.ProcessEnv,
  fetchFn?: typeof fetch,
): RuntimeClient | null {
  try {
    return RuntimeClient.fromEnv(env, fetchFn);
  } catch {
    return null;
  }
}

function asSession(session: { id: string }): RuntimeSession {
  return session as RuntimeSession;
}

/**
 * The client for `role`. Throws like `RuntimeClient.fromEnv` when the role has
 * no child token and the administrative pair is missing, or when
 * `RIG_RUNTIME_URL` is missing.
 */
export function roleRuntimeClient(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: RoleRuntimeOptions = {},
): RoleRuntimeClient {
  const childToken = roleRigToken(role, env);
  if (!childToken) return RuntimeClient.fromEnv(env, opts.fetch);
  const baseUrl = (env.RIG_RUNTIME_URL || "").trim();
  if (!baseUrl) {
    throw new Error(`RIG_RUNTIME_URL is required with ${roleRigTokenVar(role)}`);
  }
  const child = new RuntimeClient({
    baseUrl,
    token: childToken,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const admin = adminRuntimeClient(env, opts.fetch);
  const needAdmin = (what: string): RuntimeClient => {
    if (admin) return admin;
    throw new Error(
      `${what} needs the administrative RIG_RUNTIME_TOKEN: ` +
        `${roleRigTokenVar(role)} is a child token and cannot do it`,
    );
  };
  return {
    async getByName(name) {
      const own = await child.getByName(name);
      if (own || !admin) return own;
      return await admin.getByName(name);
    },
    list: async () => await needAdmin("listing sessions").list(),
    create: (input) => child.create(input),
    async prompt(session, prompt) {
      try {
        return await acpPrompt({
          baseUrl,
          token: childToken,
          sessionId: session.id,
          prompt,
          ...(opts.socket ? { socket: opts.socket } : {}),
        });
      } catch (error) {
        if (!admin || !isUnknownSessionError(error)) throw error;
        return await admin.prompt(asSession(session), prompt);
      }
    },
    async resume(id) {
      try {
        return await child.resume(id);
      } catch (error) {
        const hidden = error instanceof RuntimeHttpError &&
          (error.status === 404 || error.status === 401);
        if (!admin || !hidden) throw error;
        return await admin.resume(id);
      }
    },
    delete: async (id) => await needAdmin(`deleting session ${id}`).delete(id),
  };
}
