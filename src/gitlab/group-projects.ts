/**
 * Which rows of a GitLab group project listing are the group's own projects.
 *
 * GitLab's group projects endpoint includes projects another namespace shared
 * into the group unless `with_shared=false` is asked for, and a group
 * credential is documented to reach the group's own subgroups and projects
 * only. A row belongs to the group when its namespace is the group's path or a
 * child of it: for `slopkit` that keeps `slopkit/agency` and
 * `slopkit/dev-agency/x`, but not `slopkit-other/x` or `wsosnowski/x`.
 */
export type GroupProjectRow = {
  path_with_namespace: string;
  archived?: boolean;
};

function namespaceOf(pathWithNamespace: string): string {
  const cut = pathWithNamespace.lastIndexOf("/");
  return cut === -1 ? "" : pathWithNamespace.slice(0, cut);
}

export function projectIsInGroup(
  project: GroupProjectRow,
  group: string,
): boolean {
  const namespace = namespaceOf(project.path_with_namespace);
  return namespace === group || namespace.startsWith(`${group}/`);
}

/**
 * Split one page of a group listing into the group's own projects (not
 * archived) and the rows another namespace shared in.
 */
export function splitGroupProjects<T extends GroupProjectRow>(
  rows: readonly T[],
  group: string,
): { projects: T[]; shared: T[] } {
  const projects: T[] = [];
  const shared: T[] = [];
  for (const row of rows) {
    if (!projectIsInGroup(row, group)) shared.push(row);
    else if (!row.archived) projects.push(row);
  }
  return { projects, shared };
}
