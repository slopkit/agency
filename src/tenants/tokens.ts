/**
 * Credentials for one connection, resolved through the secret store.
 *
 * The provider answers "which token does this role use here" for every
 * identity mode, so a caller never reads `KIT_TOKEN_<ROLE>` itself. A GitHub
 * App identity (`appId` set) stores its private key, not a token: the
 * provider mints an installation token for the repository asked about and
 * keeps it until shortly before it expires.
 */
import type { IdentityRole } from "../agents/identities.ts";
import { installationTokenSource } from "../github/app-auth.ts";
import { identityFor, serviceIdentity } from "./identities.ts";
import type { SecretStore } from "./secrets.ts";
import type { ForgeConnection } from "./types.ts";

export interface TokenProvider {
  readonly connection: ForgeConnection;
  /**
   * The role's own token, or null when the role has no identity here. A
   * GitHub App identity needs `repo` (`owner/repo`) to mint one.
   */
  forRole(role: IdentityRole, repo?: string): Promise<string | null>;
  /** The token for work that belongs to no role. */
  service(repo?: string): Promise<string | null>;
  /** The webhook token or HMAC secret, or null when none is configured. */
  webhookSecret(): Promise<string | null>;
}

type Credential = { tokenRef: string; appId?: string } | undefined;

export function tokenProvider(
  connection: ForgeConnection,
  secrets: SecretStore,
  opts: { fetchFn?: typeof fetch; now?: () => number } = {},
): TokenProvider {
  const read = async (ref: string | undefined) => ref ? secrets.get(ref) : null;
  const sources = new Map<string, () => Promise<string>>();
  const tokenOf = async (identity: Credential, repo: string | undefined) => {
    if (!identity) return null;
    if (!identity.appId) return read(identity.tokenRef);
    if (!repo) {
      throw new Error(
        `GitHub App ${identity.appId} on connection ${connection.id}: a repository is needed to mint a token`,
      );
    }
    const key = `${identity.appId}\n${identity.tokenRef}\n${repo}`;
    let source = sources.get(key);
    if (!source) {
      const appId = identity.appId;
      const tokenRef = identity.tokenRef;
      const base = {
        apiUrl: connection.apiUrl,
        ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      };
      let inner: (() => Promise<string>) | null = null;
      const keyRef = tokenRef;
      source = async () => {
        if (!inner) {
          const privateKey = await read(keyRef);
          if (!privateKey) throw new Error(`GitHub App ${appId}: no private key at ${keyRef}`);
          inner = installationTokenSource(
            base,
            { appId, privateKey },
            repo,
            opts.now,
          );
        }
        return inner();
      };
      sources.set(key, source);
    }
    return source();
  };
  return {
    connection,
    forRole: (role, repo) => tokenOf(identityFor(connection, role), repo),
    service: (repo) => tokenOf(serviceIdentity(connection), repo),
    webhookSecret: () => read(connection.webhookSecretRef),
  };
}
