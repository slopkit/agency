/**
 * Session names per hosted tenant.
 *
 * A runtime's session names are global, and Agency's are predictable
 * (`agency-steward-<date>`, `agency-<project>-<iid>-<role>`). On a runtime
 * the hosted relay shares, one tenant's name would collide with another's,
 * and a tenant could take a name before another needs it, which then answers
 * 403 to its rightful owner. A hosted tenant's handler therefore carries
 * `KIT_SESSION_NAMESPACE` (`connectionEnv`), and every name it sends the
 * runtime is `<namespace>.<name>`. Agency's code keeps building and parsing
 * the plain names: the namespace is added where a name leaves for the runtime
 * and taken off where one comes back, and a session outside the namespace is
 * never shown to the handler.
 */

/** The env variable naming a handler's namespace. */
export const SESSION_NAMESPACE_VAR = "KIT_SESSION_NAMESPACE";

/** The handler's namespace, or undefined for a relay that has none. */
export function sessionNamespace(env: NodeJS.ProcessEnv): string | undefined {
  const ns = (env[SESSION_NAMESPACE_VAR] || "").trim();
  if (!ns) return undefined;
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(ns)) {
    throw new Error(`${SESSION_NAMESPACE_VAR} must be lowercase letters, digits and dashes`);
  }
  return ns;
}

/** The name the runtime keeps for `name`. */
export function namespacedName(ns: string | undefined, name: string): string {
  return ns ? `${ns}.${name}` : name;
}

/** The plain name of a runtime name in `ns`, or null for one outside it. */
export function plainName(ns: string | undefined, name: string): string | null {
  if (!ns) return name;
  const prefix = `${ns}.`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : null;
}

type Named = { name?: string };

/** `session` with its plain name, or null when it is outside `ns`. */
export function inNamespace<T extends Named>(ns: string | undefined, session: T): T | null {
  if (!ns) return session;
  if (!session.name) return null;
  const plain = plainName(ns, session.name);
  return plain === null ? null : { ...session, name: plain };
}

/**
 * A runtime client whose names live in `ns`: every name sent is namespaced,
 * every session returned carries its plain name, and a session of another
 * namespace reads as absent.
 */
export function namespacedClient<
  C extends {
    getByName(name: string): Promise<S | null>;
    list(): Promise<S[]>;
    create(input: I): Promise<S>;
  },
  S extends Named & { id: string },
  I extends { name?: string },
>(ns: string | undefined, client: C): C {
  if (!ns) return client;
  const own = (session: S): S => {
    const plain = inNamespace(ns, session);
    if (!plain) throw new Error(`session ${session.id} is outside namespace ${ns}`);
    return plain;
  };
  return {
    ...client,
    getByName: async (name: string) => {
      const found = await client.getByName(namespacedName(ns, name));
      return found ? inNamespace(ns, found) : null;
    },
    list: async () =>
      (await client.list()).map((s) => inNamespace(ns, s)).filter((s): s is S => s !== null),
    create: async (input: I) =>
      own(await client.create({ ...input, ...(input.name ? { name: namespacedName(ns, input.name) } : {}) })),
  };
}
