/**
 * Credentials for one connection, resolved through the secret store.
 *
 * The provider answers "which token does this role use here" for every
 * identity mode, so a caller never reads `KIT_TOKEN_<ROLE>` itself. GitHub App
 * installation tokens, which are minted and refreshed rather than stored, plug
 * in here with the GitHub adapter.
 */
import type { IdentityRole } from "../agents/identities.ts";
import { identityFor, serviceIdentity } from "./identities.ts";
import type { SecretStore } from "./secrets.ts";
import type { ForgeConnection } from "./types.ts";

export interface TokenProvider {
  readonly connection: ForgeConnection;
  /** The role's own token, or null when the role has no identity here. */
  forRole(role: IdentityRole): Promise<string | null>;
  /** The token for work that belongs to no role. */
  service(): Promise<string | null>;
  /** The webhook token or HMAC secret, or null when none is configured. */
  webhookSecret(): Promise<string | null>;
}

export function tokenProvider(
  connection: ForgeConnection,
  secrets: SecretStore,
): TokenProvider {
  const read = async (ref: string | undefined) => ref ? secrets.get(ref) : null;
  return {
    connection,
    forRole: (role) => read(identityFor(connection, role)?.tokenRef),
    service: () => read(serviceIdentity(connection)?.tokenRef),
    webhookSecret: () => read(connection.webhookSecretRef),
  };
}
