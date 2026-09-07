/** Ephemeral in-memory events + logs for the kit-relay dashboard. */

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
  clear: () => void;
};

const DEFAULT_MAX_EVENTS = 500;
const DEFAULT_MAX_LOG_BYTES = 1_500_000;

export function createRelayObservability(
  opts: { maxEvents?: number; maxLogBytes?: number } = {},
): RelayObservability {
  const maxEvents = opts.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxLogBytes = opts.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES;
  const eventBuf: RelayEvent[] = [];
  const logBuf: RelayLogLine[] = [];
  let logBytes = 0;

  function trimLogs(): void {
    while (logBytes > maxLogBytes && logBuf.length > 0) {
      const dropped = logBuf.shift()!;
      logBytes -= Buffer.byteLength(dropped.text, "utf8");
    }
  }

  return {
    recordEvent(event) {
      const item: RelayEvent = {
        ...event,
        at: event.at ?? new Date().toISOString(),
      };
      eventBuf.push(item);
      while (eventBuf.length > maxEvents) eventBuf.shift();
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
    clear() {
      eventBuf.length = 0;
      logBuf.length = 0;
      logBytes = 0;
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
