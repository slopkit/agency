/**
 * The protocol client, tested against a fake server over the real pipe.
 *
 * A mocked transport would assert our belief about the framing; a child process
 * asserting it at the other end of a pipe tests the framing itself. The server
 * here answers `initialize` and `documentSymbol` the way a real one does, and
 * one test makes it answer nothing so the caller's fallback can be observed.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFrameReader, startLspClient } from "./lsp.ts";

const SERVER_SOURCE = `
let buffer = Buffer.alloc(0);
function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\\r\\n\\r\\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString();
    const length = Number(/content-length:\\s*(\\d+)/i.exec(header)[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) return;
    const body = JSON.parse(buffer.subarray(start, start + length).toString());
    buffer = buffer.subarray(start + length);
    if (body.method === "initialize") {
      send({ id: body.id, result: { serverInfo: { name: "fake-lsp", version: "1.2.3" }, capabilities: {} } });
    } else if (body.method === "textDocument/documentSymbol") {
      if (body.params.textDocument.uri.endsWith("empty.ts")) {
        send({ id: body.id, result: [] });
      } else {
        send({ id: body.id, result: [
          { name: "alpha", kind: 12, range: { start: { line: 0 }, end: { line: 2 } }, selectionRange: { start: { line: 0 }, end: { line: 0 } } },
          { name: "Beta", kind: 5, range: { start: { line: 4 }, end: { line: 9 } }, children: [
            { name: "write", kind: 6, range: { start: { line: 5 }, end: { line: 8 } }, selectionRange: { start: { line: 5 }, end: { line: 5 } } }
          ] },
        ] });
      }
    } else if (body.method === "shutdown") {
      send({ id: body.id, result: null });
    }
  }
});
`;

async function serverScript(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "indexer-lsp-"));
  const path = join(dir, "server.mjs");
  await writeFile(path, SERVER_SOURCE);
  return path;
}

describe("createFrameReader", () => {
  it("reassembles a message split across chunks", () => {
    const seen: unknown[] = [];
    const read = createFrameReader((message) => seen.push(message));
    const body = JSON.stringify({ id: 1, result: { ok: true } });
    const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    read(Buffer.from(frame.slice(0, 10)));
    expect(seen).toHaveLength(0);
    read(Buffer.from(frame.slice(10)));
    expect(seen).toEqual([{ id: 1, result: { ok: true } }]);
  });

  it("keeps scanning after an unframed write", () => {
    const seen: unknown[] = [];
    const read = createFrameReader((message) => seen.push(message));
    read(Buffer.from("garbage\r\n\r\n"));
    const body = JSON.stringify({ id: 2, result: null });
    read(Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`));
    expect(seen).toEqual([{ id: 2, result: null }]);
  });
});

describe("startLspClient", () => {
  it("initializes, reports the server, and returns document symbols", async () => {
    const script = await serverScript();
    const client = startLspClient({
      command: process.execPath,
      args: [script],
      rootPath: process.cwd(),
      initTimeoutMs: 10_000,
    });
    try {
      const symbols = await client.documentSymbol("file:///repo/src/a.ts");
      expect(symbols).toHaveLength(2);
      expect(client.serverInfo()).toEqual({ name: "fake-lsp", version: "1.2.3" });
    } finally {
      await client.stop();
    }
  });

  it("reports an empty answer as empty rather than as an error", async () => {
    const script = await serverScript();
    const client = startLspClient({
      command: process.execPath,
      args: [script],
      rootPath: process.cwd(),
      initTimeoutMs: 10_000,
    });
    try {
      expect(await client.documentSymbol("file:///repo/src/empty.ts")).toEqual([]);
    } finally {
      await client.stop();
    }
  });

  it("rejects a request once the server is gone", async () => {
    const script = await serverScript();
    const client = startLspClient({
      command: process.execPath,
      args: [script],
      rootPath: process.cwd(),
      initTimeoutMs: 10_000,
    });
    await client.documentSymbol("file:///repo/src/a.ts");
    await client.stop();
    await expect(client.documentSymbol("file:///repo/src/a.ts")).rejects.toThrow(
      /not running/,
    );
  });

  it("fails a request when the server never answers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "indexer-lsp-dead-"));
    const script = join(dir, "silent.mjs");
    await writeFile(script, "setTimeout(() => {}, 10_000);\n");
    const client = startLspClient({
      command: process.execPath,
      args: [script],
      rootPath: process.cwd(),
      initTimeoutMs: 300,
    });
    try {
      await expect(client.request("initialize", {}, 300)).rejects.toThrow(/timed out/);
    } finally {
      await client.stop();
    }
  });
});
