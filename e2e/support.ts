/**
 * Shared harness for the Step definitions.
 *
 * Every Step file that runs a checkout CLI or stands up a fake forge needs the
 * same four things: the checkout root, a loopback HTTP server, a JSON answer
 * and a way to run a CLI to completion. They lived as copies in each Step file,
 * so a change to one (a timeout, an error line, a 500 handler) had to be made
 * in every new Scenario's file too.
 */
import { spawn } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The checkout the Steps run the product's own entry points from. */
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/** One JSON answer, with an optional extra headers map. */
export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

/** A request's JSON body, or `{}` when it carried none. */
export async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

/**
 * A loopback HTTP server on a free port, with its base URL and closer. A
 * throw from the handler answers 500 with the error text, so a broken Step
 * fails its request instead of hanging it.
 */
export async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const fail = (error: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    };
    try {
      Promise.resolve(handler(req, res)).catch(fail);
    } catch (error: unknown) {
      fail(error);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("local fake server did not bind a port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type ScriptResult = {
  stdout: string;
  stderr: string;
  code: number | null;
};

/**
 * Run a checkout entry point (`script` is repo-relative) under Node's
 * strip-types mode to completion. `label` names the run in a timeout line and
 * defaults to the script path.
 */
export async function runScript(opts: {
  script: string;
  args?: string[];
  env: NodeJS.ProcessEnv;
  label?: string;
  timeoutMs?: number;
}): Promise<ScriptResult> {
  const label = opts.label ?? opts.script;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return await new Promise<ScriptResult>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        path.join(REPO_ROOT, opts.script),
        ...(opts.args ?? []),
      ],
      { cwd: REPO_ROOT, env: opts.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${label} did not exit in ${timeoutMs / 1000}s: ${stderr}`));
    }, timeoutMs);
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}
