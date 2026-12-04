import { errorMessage } from "../errors.ts";
import { gitlabApiUrl } from "../gitlab/env.ts";
import { gitlabFetch } from "../gitlab/http.ts";

/**
 * Which GitLab actor is the operator, for the relay's one bot exception.
 *
 * The relay drops a note from any bot before it reads the body, because a bot
 * note is the loop signal the preflight latch exists for. The operator is the
 * one machine identity whose explicit `@kit-<role>` mention should dispatch: it
 * is how a person restarts a stopped session without visiting the MR. So the
 * drop needs one narrow exception, and this module answers the question that
 * exception asks — "is this note's author the operator's own GitLab user?"
 *
 * The answer is the **user id** behind `KIT_TOKEN_OPERATOR`, not the username
 * `kit-operator`. A webhook payload claims its author, so comparing usernames
 * would accept an impersonating payload; and the operator's credential may be a
 * group access token acting as `group_<n>_bot_…`, which no username check would
 * recognise. The id is read from `/user` once per token value and cached for
 * the process, so the check costs one request per relay pod per credential and
 * a rotated token is a cache miss rather than a stale identity.
 *
 * Every way of failing to establish the identity answers "not the operator":
 * an unset token, a failed read, a read without an id, and a payload without an
 * id. The check is an authorisation rule, so it fails closed. A failed read is
 * never cached — a transient 502 must not disable dispatch until the pod
 * restarts — and the log line names the reason and never the token.
 */

/** The `user` object a GitLab webhook carries on the event. */
export type OperatorActor =
  | { id?: number | string | null; username?: string | null }
  | null
  | undefined;

export type OperatorIdentity = {
  /** True only for the operator's own GitLab user, resolved from its token. */
  isOperator: (user: OperatorActor) => Promise<boolean>;
};

export type OperatorIdentityDeps = {
  env?: NodeJS.ProcessEnv;
  /** Stubbed in tests; the real read is one `GET /user`. */
  fetch?: typeof fetch;
  log?: (message: string) => void;
};

/**
 * A GitLab user id, or `null` for anything that is not one.
 *
 * Nothing is coerced into an id: this value is compared as an authorisation
 * claim, so a boolean, a fraction, or a string that is not plain digits answers
 * "not an id" rather than becoming one. `Number(true)` is `1`, `Number("1e3")`
 * is `1000`, and both would otherwise pass. A webhook sends a number; a
 * digits-only string is tolerated because some payload shapes stringify it.
 */
function positiveId(value: unknown): number | null {
  if (typeof value === "string") {
    if (!/^\d+$/.test(value)) return null;
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  }
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

export function createOperatorIdentity(
  deps: OperatorIdentityDeps = {},
): OperatorIdentity {
  const env = deps.env ?? process.env;
  const read = deps.fetch ?? fetch;
  const log = deps.log ?? ((message: string) => console.log(`relay: ${message}`));
  let cached: { token: string; userId: number } | undefined;

  /** The operator's user id for this token, or `null` when it cannot be read. */
  async function operatorUserId(token: string): Promise<number | null> {
    if (cached?.token === token) return cached.userId;
    let res: Response;
    try {
      res = await gitlabFetch({
        apiUrl: gitlabApiUrl(env),
        token,
        fetchFn: read,
        path: "/user",
      });
    } catch (error) {
      log(`operator identity unknown (user read failed: ${errorMessage(error)})`);
      return null;
    }
    if (!res.ok) {
      log(`operator identity unknown (user read → ${res.status})`);
      return null;
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (error) {
      log(`operator identity unknown (unreadable user body: ${errorMessage(error)})`);
      return null;
    }
    const userId = positiveId((body as { id?: unknown } | null)?.id);
    if (userId == null) {
      log("operator identity unknown (user read carried no id)");
      return null;
    }
    cached = { token, userId };
    return userId;
  }

  return {
    async isOperator(user) {
      const token = (env.KIT_TOKEN_OPERATOR || "").trim();
      if (!token) {
        log("operator identity unknown (KIT_TOKEN_OPERATOR unset)");
        return false;
      }
      const claim = positiveId(user?.id);
      // A payload with no id cannot prove it is the operator, and a username is
      // not proof of anything. Dropped without a read: this is every access
      // token bot note that happens to match, and none of them is a request.
      if (claim == null) return false;
      const operatorId = await operatorUserId(token);
      return operatorId != null && operatorId === claim;
    },
  };
}
