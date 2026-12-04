#!/usr/bin/env node
/**
 * Fetch DiceBear Micah PNGs for each agent identity (fully pinned; no seed).
 * Writes into src/identities/avatars/.
 */
import { writeFile } from "node:fs/promises";
import {
  AGENT_IDENTITIES,
  micahAvatarUrl,
} from "../src/agents/identities.ts";

async function main() {
  for (const id of AGENT_IDENTITIES) {
    const url = micahAvatarUrl(id.micah);
    console.log(`${id.role}: ${url}`);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`fetch ${id.role}: ${res.status} ${await res.text()}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(id.avatarPath, buf);
    console.log(`  → ${id.avatarPath} (${buf.length} bytes)`);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
