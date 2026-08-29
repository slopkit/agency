#!/usr/bin/env node
import { syncPush } from "../sync/push.ts";

const root = process.cwd();
const result = await syncPush(root);
console.log(
  JSON.stringify(
    { itemCount: result.items.length, conflicts: result.conflicts },
    null,
    2,
  ),
);
for (const item of result.items) {
  console.log(
    `- ${item.path} mr=${item.frontmatter.mr_iid ?? "-"} issue=${
      item.frontmatter.gitlab_iid ?? "-"
    }`,
  );
}
