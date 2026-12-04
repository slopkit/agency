#!/usr/bin/env node
import { syncPush } from "../sync/push.ts";

if (import.meta.main) {
  const root = process.cwd();
  const result = await syncPush(root);
  console.log(
    JSON.stringify(
      { itemCount: result.items.length },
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
}
