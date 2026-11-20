/**
 * A minimal Language Server Protocol client over stdio.
 *
 * The map wants one capability (`textDocument/documentSymbol`) from whichever
 * server the project already runs. A full client library would bring transport,
 * capability negotiation, and lifecycle management for every request the
 * protocol defines; this speaks the framing and the five messages the map uses.
 *
 * Framing is the protocol's own: `Content-Length: N\r\n\r\n<json>`. A server
 * that writes a header this parser does not understand is a broken server, and
 * the call times out rather than returning partial symbols.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

export type LspClient = {
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
  notify: (method: string, params: unknown) => void;
  /** Document symbols for one file URI. Empty when the server has none. */
  documentSymbol: (uri: string, timeoutMs?: number) => Promise<unknown[]>;
  stop: () => Promise<void>;
  serverInfo: () => { name?: string; version?: string };
};

const DEFAULT_TIMEOUT_MS = 20_000;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

/** Incremental `Content-Length` framed reader. */
export function createFrameReader(
  onMessage: (message: JsonRpcMessage) => void,
): (chunk: Buffer) => void {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = buffer.subarray(0, headerEnd).toString("utf8");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        // An unframed write would desynchronise every later message; drop the
        // header and keep scanning rather than blocking the stream forever.
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + length) return;
      const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
      buffer = buffer.subarray(bodyStart + length);
      try {
        const parsed = JSON.parse(body) as JsonRpcMessage;
        onMessage(parsed);
      } catch {
        // One malformed message must not end the session; the next frame is
        // still framed correctly.
      }
    }
  };
}

function write(child: ChildProcessWithoutNullStreams, message: JsonRpcMessage): void {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}

/**
 * Start a server and initialize it against a project root.
 *
 * `rootPath` is the checkout the server should index. The returned client owns
 * the process; call `stop()` even on a failed run, or a server outlives the job.
 */
export function startLspClient(opts: {
  command: string;
  args?: string[];
  rootPath: string;
  /** Seconds to wait for `initialize`; a cold rust-analyzer is slow. */
  initTimeoutMs?: number;
}): LspClient {
  const child = spawn(opts.command, opts.args ?? [], {
    cwd: opts.rootPath,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed = false;
  let serverInfo: { name?: string; version?: string } = {};

  const failAll = (error: Error): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(error);
    }
  };

  const reader = createFrameReader((message) => {
    if (message.id === undefined) return; // notification (diagnostics, logs)
    const entry = typeof message.id === "number" ? pending.get(message.id) : undefined;
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(message.id as number);
    if (message.error) {
      entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
      return;
    }
    entry.resolve(message.result);
  });

  child.stdout.on("data", reader);
  child.on("exit", () => {
    closed = true;
    failAll(new Error("language server exited"));
  });
  child.on("error", (error) => {
    closed = true;
    failAll(error instanceof Error ? error : new Error(String(error)));
  });

  const request = (
    method: string,
    params: unknown,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<unknown> => {
    if (closed) return Promise.reject(new Error("language server is not running"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      write(child, { id, method, params });
    });
  };

  const notify = (method: string, params: unknown): void => {
    if (closed) return;
    write(child, { method, params });
  };

  const rootUri = `file://${opts.rootPath.replace(/\/+$/, "")}`;
  const initialized = request(
    "initialize",
    {
      processId: process.pid,
      rootUri,
      rootPath: opts.rootPath,
      workspaceFolders: [{ uri: rootUri, name: opts.rootPath.split("/").pop() ?? "project" }],
      capabilities: {
        textDocument: {
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
      },
    },
    opts.initTimeoutMs ?? 60_000,
  ).then((result) => {
    const info = (result ?? {}) as { serverInfo?: { name?: string; version?: string } };
    serverInfo = info.serverInfo ?? {};
    notify("initialized", {});
    return result;
  });

  // Every later request waits for `initialize`: a server asked for symbols
  // before it has answered `initialize` may refuse the connection.
  const rpc = (method: string, params: unknown, timeoutMs?: number): Promise<unknown> =>
    initialized.then(() => request(method, params, timeoutMs));

  return {
    request: rpc,
    notify,
    async documentSymbol(uri, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const result = await rpc(
        "textDocument/documentSymbol",
        { textDocument: { uri } },
        timeoutMs,
      );
      return Array.isArray(result) ? result : [];
    },
    serverInfo: () => serverInfo,
    async stop() {
      if (closed) return;
      closed = true;
      failAll(new Error("language server stopped"));
      try {
        child.stdin.end();
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
      // Give the process a moment, then insist: a server that ignores SIGTERM
      // would otherwise keep the job's process group alive.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
          resolve();
        }, 2_000);
        child.on("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}
