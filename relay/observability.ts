/** Ephemeral in-memory events + logs for the kit-relay dashboard. */
import type { RelayEventLog } from "./event-log.ts";

export type RelayEvent = {
  at: string;
  kind: string;
  projectId?: string;
  mrIid?: number;
  role?: string;
  action?: string;
  sessionName?: string;
  sessionId?: string;
  detail?: string;
  ok?: boolean;
};

export type RelayLogLine = {
  at: string;
  level: "info" | "error";
  text: string;
};

export type RelayObservability = {
  recordEvent: (event: Omit<RelayEvent, "at"> & { at?: string }) => RelayEvent;
  recordLog: (
    level: "info" | "error",
    text: string,
    at?: string,
  ) => RelayLogLine;
  events: (limit?: number) => RelayEvent[];
  logs: (limit?: number) => RelayLogLine[];
  sessions: () => Array<{
    name: string;
    id?: string;
    projectId?: string;
    mrIid?: number;
    role?: string;
    lastAt: string;
  }>;
  /**
   * The durable log this ring persists into — `null` when it has none, and
   * `undefined` on a ring nobody built for the relay. That third state is what
   * lets the handler recognise its own ring instead of replacing it.
   */
  persisted?: RelayEventLog | null;
};

const DEFAULT_MAX_EVENTS = 500;
const DEFAULT_MAX_LOG_BYTES = 1_500_000;

export function createRelayObservability(
  opts: {
    maxEvents?: number;
    maxLogBytes?: number;
    /**
     * Durable copy of every event, called after the ring push. Construction-time
     * only, so whatever swaps the singleton does not have to know about a
     * database.
     */
    persist?: (event: RelayEvent) => void;
    /** The log behind `persist`, reported so the handler can reuse its own ring. */
    persisted?: RelayEventLog | null;
  } = {},
): RelayObservability {
  const maxEvents = opts.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxLogBytes = opts.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES;
  const eventBuf: RelayEvent[] = [];
  const logBuf: RelayLogLine[] = [];
  let logBytes = 0;
  let persistFailed = false;

  function trimLogs(): void {
    while (logBytes > maxLogBytes && logBuf.length > 0) {
      const dropped = logBuf.shift()!;
      logBytes -= Buffer.byteLength(dropped.text, "utf8");
    }
  }

  return {
    persisted: opts.persisted,
    recordEvent(event) {
      const item: RelayEvent = {
        ...event,
        at: event.at ?? new Date().toISOString(),
      };
      eventBuf.push(item);
      while (eventBuf.length > maxEvents) eventBuf.shift();
      if (opts.persist) {
        try {
          opts.persist(item);
        } catch (error) {
          // Once, not per event: a dead database would otherwise bury the log
          // ring under its own failure. A log line, not an event — an event
          // would call persist again and recurse.
          if (!persistFailed) {
            persistFailed = true;
            console.error(
              `relay: event log append failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
      return item;
    },
    recordLog(level, text, at) {
      const item: RelayLogLine = {
        at: at ?? new Date().toISOString(),
        level,
        text,
      };
      logBuf.push(item);
      logBytes += Buffer.byteLength(text, "utf8");
      trimLogs();
      return item;
    },
    events(limit = 100) {
      return eventBuf.slice(-limit).reverse();
    },
    logs(limit = 500) {
      return logBuf.slice(-limit);
    },
    sessions() {
      const byName = new Map<
        string,
        {
          name: string;
          id?: string;
          projectId?: string;
          mrIid?: number;
          role?: string;
          lastAt: string;
        }
      >();
      for (const event of eventBuf) {
        if (!event.sessionName) continue;
        byName.set(event.sessionName, {
          name: event.sessionName,
          id: event.sessionId,
          projectId: event.projectId,
          mrIid: event.mrIid,
          role: event.role,
          lastAt: event.at,
        });
      }
      return [...byName.values()].sort((a, b) =>
        b.lastAt.localeCompare(a.lastAt)
      );
    },
  };
}

let shared = createRelayObservability();

export function getRelayObservability(): RelayObservability {
  return shared;
}

export function setRelayObservability(next: RelayObservability): void {
  shared = next;
}

/** Install console tee once so `relay:` lines appear on the dashboard. */
let consoleTeed = false;

export function installRelayConsoleTee(
  obs: RelayObservability = getRelayObservability(),
): void {
  if (consoleTeed) return;
  consoleTeed = true;
  const origLog = console.log.bind(console);
  const origErr = console.error.bind(console);
  console.log = (...args: unknown[]) => {
    origLog(...args);
    const text = args.map(String).join(" ");
    if (text.startsWith("relay:")) obs.recordLog("info", text);
  };
  console.error = (...args: unknown[]) => {
    origErr(...args);
    const text = args.map(String).join(" ");
    if (text.startsWith("relay:")) obs.recordLog("error", text);
  };
}
