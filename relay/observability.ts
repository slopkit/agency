/** Ephemeral in-memory events + logs for the kit-relay dashboard. */
import { errorMessage } from "../src/errors.ts";
import type { RelayEventLog } from "./event-log.ts";

export type RelayEvent = {
  at: string;
  kind: string;
  projectId?: string;
  mrIid?: number;
  role?: string;
  action?: string;
  /**
   * Why the wake happened (`human_note`, `operator_note`, `ci_failed`, …), so a
   * reader can tell an operator-requested run from a person's comment without
   * reconstructing it from the MR.
   */
  reason?: string;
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

/**
 * One row of the dashboard's session list: the newest event per session name.
 *
 * The ring, the API route, and the renderer all read this shape, so it is
 * declared once here — a field added to a session row that the renderer's own
 * copy does not know about is a row that silently loses it.
 */
export type RelaySessionSummary = {
  name: string;
  id?: string;
  projectId?: string;
  mrIid?: number;
  role?: string;
  lastAt: string;
};

/** The bucket of `readEvents` a read answered from, and how trustworthy it is. */
export type EventRead = {
  eventSource: "postgres" | "memory";
  /**
   * `postgres` with `false` means the newest events are still in the ring: the
   * rows come back merged with the ring and the caller should say so.
   */
  caughtUp: boolean;
  events: RelayEvent[];
};

/** Where the ring's events are written, in recording order. */
export type EventPersist = (event: RelayEvent) => Promise<void>;

export type RelayObservability = {
  recordEvent: (event: Omit<RelayEvent, "at"> & { at?: string }) => RelayEvent;
  recordLog: (
    level: "info" | "error",
    text: string,
    at?: string,
  ) => RelayLogLine;
  events: (limit?: number) => RelayEvent[];
  logs: (limit?: number) => RelayLogLine[];
  sessions: () => RelaySessionSummary[];
  /**
   * The durable log this ring persists into — `null` when it has none, and
   * `undefined` on a ring nobody built for the relay. That third state is what
   * lets the handler recognise its own ring instead of replacing it.
   */
  persisted?: RelayEventLog | null;
  /**
   * Events for a dashboard or a CI dump: the durable log once it has caught up
   * with the ring, else the ring itself.
   *
   * The ring is the truth about "what just happened" — an event is in it the
   * moment it is recorded — so a read that preferred Postgres whenever it had
   * rows would hide the one event a post-mortem opens the dashboard to see.
   * Merging is not enough either: a slow append puts the row back after it.
   */
  readEvents: (limit: number) => Promise<EventRead>;
  /** Resolves once every queued append has landed (tests, shutdown). */
  flushed: () => Promise<void>;
  /** False while the durable log is missing the ring's newest event. */
  isCaughtUp: () => boolean;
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
    persist?: EventPersist;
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
  // The writes are chained, not fired independently: one failing append must
  // not put the next row in the table first, or the log's head would move past
  // an event that is still missing. The chain never rejects — a rejection here
  // would be an unhandled one, and the failure is reported once below.
  let chain: Promise<void> = Promise.resolve();
  // The newest event the table has accepted. Everything after it is still in
  // the ring, which is what "not caught up" means for a read.
  let written: RelayEvent | undefined;

  function persistNow(event: RelayEvent): void {
    if (!opts.persist) return;
    const persist = opts.persist;
    chain = chain
      .then(() => persist(event))
      .then(() => {
        written = event;
      })
      .catch((error) => {
        // Once, not per event: a dead database would otherwise bury the log
        // ring under its own failure. A log line, not an event — an event
        // would call persist again and recurse.
        if (!persistFailed) {
          persistFailed = true;
          console.error(
            `relay: event log append failed: ${
              errorMessage(error)
            }`,
          );
        }
      })
      // The handler above returns undefined, which turns the chain rejecting
      // into resolved; without this the one failed append would leave the
      // chain rejected forever and every later append would be swallowed.
      .catch(() => {});
  }

  function trimLogs(): void {
    while (logBytes > maxLogBytes && logBuf.length > 0) {
      const dropped = logBuf.shift()!;
      logBytes -= Buffer.byteLength(dropped.text, "utf8");
    }
  }

  /**
   * Is every event still in the ring already in the table?
   *
   * Compared by identity, not by timestamp: two events can share a millisecond,
   * and the queue is in order, so "the tail was written" is exact.
   */
  function caughtUpWithRing(): boolean {
    const tail = eventBuf.at(-1);
    if (!tail) return true;
    return written === tail;
  }

  return {
    persisted: opts.persisted,
    flushed() {
      return chain;
    },
    isCaughtUp() {
      return caughtUpWithRing();
    },
    recordEvent(event) {
      const item: RelayEvent = {
        ...event,
        at: event.at ?? new Date().toISOString(),
      };
      eventBuf.push(item);
      while (eventBuf.length > maxEvents) eventBuf.shift();
      persistNow(item);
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
    async readEvents(limit) {
      const log = opts.persisted;
      if (log) {
        if (caughtUpWithRing()) {
          try {
            const events = await log.recent(limit);
            // An empty table with a caught-up writer is "nothing recorded yet";
            // keep reading the ring for it so a fresh database and a lost one
            // look the same to the caller.
            if (events.length > 0) {
              return { eventSource: "postgres", caughtUp: true, events };
            }
          } catch (error) {
            console.error(
              `relay: event log read failed: ${
                errorMessage(error)
              }`,
            );
          }
        }
      }
      return { eventSource: "memory", caughtUp: false, events: eventBuf.slice(-limit).reverse() };
    },
    sessions() {
      const byName = new Map<string, RelaySessionSummary>();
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
