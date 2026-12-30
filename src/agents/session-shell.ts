/**
 * Flue's local sandbox with a shell that returns when the command ends.
 *
 * Flue's `local()` waits for the `close` event, which comes only when every
 * process that inherited the output pipes has gone. A role that starts a test
 * server with `cd app && node server.ts > log 2>&1 &` leaves a background
 * subshell holding them, so the command never returned and the role stood
 * still: the tester of slopkit/roast!52 hung three times in one run, once for
 * 28 minutes. Flue 2.3.1 still waits this way.
 *
 * Here the end of the shell itself ends the command. Background processes keep
 * running, and their pipes are still read so that a later write cannot fail.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { isAbsolute, resolve as resolvePath } from "node:path";
import type { SandboxFactory, ShellResult } from "@flue/runtime";
import { local, type LocalSandboxOptions } from "@flue/runtime/node";

/** How long the output must be quiet, after the shell ended, to be complete. */
const QUIET_MS = 250;
/** A background process that keeps writing does not hold the command longer. */
const MAX_DRAIN_MS = 3_000;
/** The wait ends this long before the caller's time limit, which would discard the result. */
const DEADLINE_MARGIN_MS = 100;
/** The same limits as Flue's own shell. */
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024;
const KILL_GRACE_MS = 2_000;

export const BACKGROUND_NOTE =
  "[agency] A background process still holds this command's output. It keeps running; what it writes from now on is not shown.";

/**
 * The host variables Flue's `local()` passes on by default; everything else is
 * named by the caller. `session-shell.test.ts` compares both shells, so a
 * change in Flue's list fails there.
 */
const INHERITED_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "HOSTNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
];

function shellEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

let bashPath: string | true | undefined;

/** Bash by absolute path, as Flue picks it; the platform's shell without it. */
function shellPath(): string | true {
  if (bashPath === undefined) {
    const probe = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" });
    const found = probe.status === 0 ? probe.stdout.trim() : "";
    bashPath = found.startsWith("/") ? found : true;
  }
  return bashPath;
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
}

/** Let go of the pipes without closing them: a closed one kills its writer. */
function release(child: ChildProcess): void {
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    stream.removeAllListeners("data");
    stream.on("error", () => {});
    stream.resume();
    if ("unref" in stream && typeof stream.unref === "function") stream.unref();
  }
}

function runShell(
  command: string,
  opts: {
    cwd: string;
    env: Record<string, string>;
    signal?: AbortSignal;
    /** When `signal` fires by itself, as a `Date.now()` time. */
    deadline?: number;
  },
): Promise<ShellResult> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd: opts.cwd,
      env: opts.env,
      shell: shellPath(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let settled = false;
    let exited: { code: number | null } | undefined;
    let quiet: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;
    let stopped = false;

    const onAbort = () => {
      stopped = true;
      signalGroup(child, "SIGTERM");
      // Not cleared when the command settles: a process that ignores SIGTERM
      // must still go, also when the shell itself went at once.
      setTimeout(() => signalGroup(child, "SIGKILL"), KILL_GRACE_MS).unref();
    };
    const settle = (note?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(quiet);
      clearTimeout(drain);
      opts.signal?.removeEventListener("abort", onAbort);
      opts.signal?.removeEventListener("abort", stopWaiting);
      const lines = [stderr];
      if (truncated) {
        lines.push(`[agency] The output exceeded ${MAX_OUTPUT_CHARS} characters; the command was stopped.`);
      } else if (note) {
        lines.push(note);
      }
      const code = exited?.code ?? (stopped ? 124 : 1);
      resolve({
        stdout,
        stderr: lines.filter(Boolean).join("\n"),
        exitCode: truncated ? 1 : code,
      });
    };
    const stopWaiting = () => {
      release(child);
      settle(stopped ? undefined : BACKGROUND_NOTE);
    };
    const waitAtMost = (ms: number) => {
      const left = (opts.deadline ?? Infinity) - Date.now() - DEADLINE_MARGIN_MS;
      return setTimeout(stopWaiting, Math.max(0, Math.min(ms, left)));
    };
    const waitForQuiet = () => {
      clearTimeout(quiet);
      quiet = waitAtMost(QUIET_MS);
    };
    const onData = (chunk: string, target: "stdout" | "stderr") => {
      if (truncated) return;
      if (target === "stdout") stdout += chunk;
      else stderr += chunk;
      if (stdout.length + stderr.length > MAX_OUTPUT_CHARS) {
        // Past the end of the command there is only the wait to give up.
        if (exited) return stopWaiting();
        truncated = true;
        signalGroup(child, "SIGTERM");
      }
      if (exited) waitForQuiet();
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => onData(chunk, "stdout"));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => onData(chunk, "stderr"));
    child.once("error", (error) => {
      stderr ||= error.message;
      settle();
    });
    child.once("exit", (code) => {
      exited = { code };
      // The command is over. From here an abort ends the wait only; what it
      // left running is not signalled.
      if (!stopped) {
        opts.signal?.removeEventListener("abort", onAbort);
        opts.signal?.addEventListener("abort", stopWaiting, { once: true });
      }
      waitForQuiet();
      drain = waitAtMost(MAX_DRAIN_MS);
    });
    // Every pipe is closed: nothing was left behind, so there is no wait.
    child.once("close", (code) => {
      exited ??= { code };
      settle();
    });

    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  const message = reason instanceof Error && reason.message
    ? reason.message
    : "The operation was aborted.";
  return new DOMException(message, "AbortError");
}

/** `local()`, with a shell that does not wait for background processes. */
export function sessionShell(options: LocalSandboxOptions = {}): SandboxFactory {
  const files = local(options);
  const cwd = resolvePath(options.cwd ?? process.cwd());
  return {
    ...files,
    async createSandbox(context) {
      const sandbox = await files.createSandbox(context);
      const baseEnv = shellEnv(options.env);
      return {
        ...sandbox,
        async exec(command, opts) {
          const { signal, timeoutMs } = opts ?? {};
          if (signal?.aborted) throw abortError(signal);
          const stops = [
            ...(signal ? [signal] : []),
            ...(timeoutMs === undefined ? [] : [AbortSignal.timeout(timeoutMs)]),
          ];
          const dir = opts?.cwd ?? cwd;
          const result = await runShell(command, {
            cwd: isAbsolute(dir) ? dir : resolvePath(cwd, dir),
            env: { ...baseEnv, ...opts?.env },
            ...(stops.length > 0 ? { signal: AbortSignal.any(stops) } : {}),
            ...(timeoutMs === undefined ? {} : { deadline: Date.now() + timeoutMs }),
          });
          if (signal?.aborted) throw abortError(signal);
          return result;
        },
      };
    },
  };
}
