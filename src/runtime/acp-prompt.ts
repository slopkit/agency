/**
 * One ACP request over the runtime's `/v1/acp` WebSocket, as a non-administrative
 * token.
 *
 * A Rig child token may not call `POST /v1/sessions/{id}/acp` or `/prompt`
 * (both administrative); it drives the sessions it created over the ACP
 * transport instead. Each call opens a connection, sends `initialize`, sends
 * the one request, waits for its answer and closes. The token travels as the
 * upgrade's `Authorization: Bearer` header (Node's WebSocket takes `headers`).
 * A stop would be `session/close`, but Agency deletes rather than stops, and a
 * delete stays administrative (`role-runtime.ts`).
 *
 * The answer to a prompt carries only the stop reason; the agent's words arrive
 * as `session/update` notifications on the way, and are joined into `text` the
 * way `RuntimeClient.prompt` joins its `agent_message_chunk` updates.
 */

export type AcpPromptResult = { stopReason: string; text: string };

/** A JSON-RPC error the runtime answered with. `unknown session …` is -32602. */
export class AcpRpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Whether `error` says the token cannot see the session (or it is gone). */
export function isUnknownSessionError(error: unknown): boolean {
  return error instanceof AcpRpcError && /unknown session/i.test(error.message);
}

/** The slice of the WHATWG WebSocket this module uses. */
export type AcpSocket = {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { code?: number; reason?: string }) => void,
  ): void;
};

export type AcpSocketFactory = (
  url: string,
  init: { headers: Record<string, string> },
) => AcpSocket;

const nodeSocket: AcpSocketFactory = (url, init) =>
  // Node's WebSocket (undici) accepts `{ headers }` in place of the protocols.
  new WebSocket(url, init as unknown as string[]) as unknown as AcpSocket;

export type AcpCallOptions = {
  /** Runtime base URL (`RIG_RUNTIME_URL`); `https` becomes `wss`. */
  baseUrl: string;
  /** A token bound to no session, holding `acp`. */
  token: string;
  socket?: AcpSocketFactory;
};

export function acpUrl(baseUrl: string): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/v1/acp`);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.toString();
}

type RpcMessage = {
  id?: number | string | null;
  method?: string;
  params?: {
    update?: { sessionUpdate?: string; content?: { text?: unknown } };
  };
  result?: { stopReason?: string } & Record<string, unknown>;
  error?: { code?: number; message?: string };
};

/**
 * Send `method` with `params` after `initialize`; resolve with its result and
 * the agent text streamed before it.
 */
function acpCall(
  opts: AcpCallOptions,
  method: string,
  params: Record<string, unknown>,
): Promise<{ result: RpcMessage["result"]; text: string }> {
  const open = opts.socket ?? nodeSocket;
  const socket = open(acpUrl(opts.baseUrl), {
    headers: { authorization: `Bearer ${opts.token}` },
  });
  const chunks: string[] = [];
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
      try {
        socket.close();
      } catch {
        // already closed
      }
    };
    const send = (message: Record<string, unknown>) =>
      socket.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
    socket.addEventListener("open", () => {
      send({
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      });
    });
    socket.addEventListener("message", (event) => {
      let message: RpcMessage;
      try {
        message = JSON.parse(String(event.data)) as RpcMessage;
      } catch {
        return;
      }
      if (message.method) {
        if (
          message.method === "session/update" &&
          message.params?.update?.sessionUpdate === "agent_message_chunk"
        ) {
          const text = message.params.update.content?.text;
          if (typeof text === "string") chunks.push(text);
        }
        // A request from the agent (permission, file access): this client
        // offers none, so say so rather than leave the turn waiting.
        if (message.id !== undefined && message.id !== null) {
          send({
            id: message.id,
            error: { code: -32601, message: `${message.method} is not supported` },
          });
        }
        return;
      }
      if (message.error) {
        const error = new AcpRpcError(
          message.error.code ?? -32603,
          message.error.message ?? `${method} failed`,
        );
        finish(() => reject(error));
        return;
      }
      if (message.id === 1) {
        send({ id: 2, method, params });
        return;
      }
      if (message.id === 2) {
        finish(() => resolve({ result: message.result, text: chunks.join("") }));
      }
    });
    socket.addEventListener("error", () => {
      finish(() => reject(new Error(`ACP ${method}: connection failed`)));
    });
    socket.addEventListener("close", (event) => {
      finish(() =>
        reject(
          new Error(
            `ACP ${method}: connection closed before the answer` +
              (event.code ? ` (${event.code}${event.reason ? ` ${event.reason}` : ""})` : ""),
          ),
        ));
    });
  });
}

/** One turn in `sessionId`, answered when the turn ends. */
export async function acpPrompt(
  opts: AcpCallOptions & { sessionId: string; prompt: string },
): Promise<AcpPromptResult> {
  const { result, text } = await acpCall(opts, "session/prompt", {
    sessionId: opts.sessionId,
    prompt: [{ type: "text", text: opts.prompt }],
  });
  return { stopReason: result?.stopReason ?? "end_turn", text };
}
