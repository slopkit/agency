/**
 * The name shapes a forge gives machine accounts.
 *
 * `isMachineUsername` reads them directly; the env tenant's connection stores
 * the same source string as its `machinePattern`. Keeping the source here means
 * the two cannot drift while one stays a predicate and the other stays data.
 */

/** Source for the machine-name rule, with the flags applied by each reader. */
export const MACHINE_USERNAME_SOURCE =
  "(?:^|_)bot(?:_|$)|_bot_|(?:group|project)_\\d+_bot_?";

export const MACHINE_USERNAME = new RegExp(MACHINE_USERNAME_SOURCE, "i");

/** The relay's own GitLab user, which is not an agent identity. */
export const RELAY_USERNAME = "kit-relay";
