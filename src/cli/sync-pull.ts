#!/usr/bin/env node
/**
 * GitLab → fs pull entrypoint.
 * Pass JSON on stdin: { files: SyncPullFile[] } (relay/CI fills this later).
 */
import { syncPull } from "../sync/pull.ts";

if (import.meta.main) {
  const root = process.cwd();
  const text = await new Response(process.stdin).text();
  const payload = text.trim()
    ? JSON.parse(text) as { files?: unknown }
    : { files: [] };
  const files = Array.isArray(payload.files) ? payload.files : [];
  const result = await syncPull(root, files as Parameters<typeof syncPull>[1]);
  console.log(JSON.stringify(result, null, 2));
}
