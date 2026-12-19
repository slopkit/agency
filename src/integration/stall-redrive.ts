/**
 * The nightly re-drive: one wake per waiting period, then a person.
 *
 * The report already names the merge requests nobody is moving. Naming them
 * changed nothing, because the relay is edge-driven: a session that ended after
 * its last event has no next event to wake it, and the dispatch preflight
 * refuses to prompt a role that already posted with no human write since. So
 * the fleet had a reader and no actor.
 *
 * This module is the decision between the report and the relay. It is pure: the
 * findings, last night's ledger and tonight's night in, intents, escalations,
 * skips and deferrals out. The caller sends the intents and writes the ledger,
 * so every rule that says "again" or "a person" is a unit test rather than a
 * live query.
 *
 * A key is one *waiting period*: the merge request, the role, and the newest
 * `add` of the status label the merge request still carries. The age is
 * deliberately absent — it moves every night, and a key containing it would make
 * every night a new stall. The project is absent for the same reason the issue
 * it lives in carries it: one ledger per project, so the description's own
 * scope is the project.
 *
 * Both questions produce that key: a lane nobody was ever asked to start, and an
 * approved merge whose step stopped. They are one list, one cap and one ledger,
 * because a week-old approval must not be deferred behind three young lanes and
 * a waiting period both questions found must send one wake rather than two.
 */
import { errorMessage } from "../errors.ts";

/**
 * How many findings one night may drive.
 *
 * A small single digit: enough that a bad label rule is visible in the trace
 * without turning a night into a fleet. Findings past it are deferred and say
 * so, and a deferral is not an attempt.
 */
export const REDRIVE_CAP = 3;

/** One waiting period: what the replay of a night is keyed on. */
export type RedriveKey = {
  iid: number;
  role: string;
  statusLabel: string;
  /** ISO timestamp of the newest `add` of `statusLabel`, as GitLab sent it. */
  clockAt: string;
};

/**
 * One finding the night considered, from either question.
 *
 * The lane question's findings and an approved stall's are the same shape: the
 * four key fields and the age that orders them. A stall's role is the rule the
 * relay's own label check uses, and its clock is the approval label's newest
 * `add`, so the key a stalled approval is driven on is the one the relay
 * re-reads before it dispatches.
 */
export type RedriveFinding = RedriveKey & { ageHours: number };

export type RedriveOutcome = "sent" | "skipped" | "refused" | "escalated";

/** One line of the ledger in the staleness issue. */
export type RedriveAttempt = RedriveKey & {
  /** The UTC night this line was written, `YYYY-MM-DD`. */
  night: string;
  outcome: RedriveOutcome;
  /** Why a skip or a refusal happened. Dropped for the other outcomes. */
  reason?: string;
};

/** A request the job intends to send, with the answer it got. */
export type RedriveResult = RedriveKey & {
  outcome: "sent" | "skipped" | "refused";
  reason?: string;
};

/** A key whose earlier attempt must not be repeated: it waits on a person now. */
export type RedriveEscalation = RedriveKey & { attemptedOn: string };

export type RedrivePlan = {
  /** Keys to ask the relay to wake, in the findings' order, at most `cap`. */
  sends: RedriveKey[];
  /** Keys with an accepted attempt (or an escalation) from an earlier night. */
  escalations: RedriveEscalation[];
  /** Keys already handled tonight, whatever that handling was. */
  already: Array<RedriveKey & { outcome: RedriveOutcome }>;
  /** Keys past the night's cap. Not attempted, and so tried tomorrow. */
  deferred: RedriveKey[];
  cap: number;
};

/** The identity of a waiting period, as one string a map can hold. */
export function redriveKey(key: RedriveKey): string {
  return `${key.iid}:${key.role}:${key.statusLabel}:${key.clockAt}`;
}

/** The key a finding names. The lane's own role and clock, nothing guessed. */
export function redriveKeyOf(finding: RedriveFinding): RedriveKey {
  return {
    iid: finding.iid,
    role: finding.role,
    statusLabel: finding.statusLabel,
    clockAt: finding.clockAt,
  };
}

/**
 * The night's one list: deduplicated by key, oldest waiting period first.
 *
 * Two questions can name the same waiting period — an approved MR whose role
 * never wrote since the approval clock is a lane finding and a stall — and a key
 * may only spend one slot, send one wake and hold one ledger line. Ordering by
 * age before the cap is what keeps three young lane findings from deferring a
 * week-old approval without a word.
 */
function orderedFindings(
  findings: readonly RedriveFinding[],
): RedriveFinding[] {
  const seen = new Set<string>();
  const ordered: RedriveFinding[] = [];
  for (const finding of findings) {
    const key = redriveKey(finding);
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(finding);
  }
  return ordered.sort((a, b) =>
    b.ageHours - a.ageHours ||
    a.iid - b.iid ||
    a.role.localeCompare(b.role) ||
    a.statusLabel.localeCompare(b.statusLabel) ||
    a.clockAt.localeCompare(b.clockAt)
  );
}

/**
 * What tonight may do with each finding.
 *
 * - an attempt written tonight, of any outcome → nothing: a second run of the
 *   job the same night must not drive (or escalate) what the first one handled;
 * - an accepted attempt or an escalation from an earlier night → no dispatch,
 *   one line naming the merge request as needing a person. Nothing is attempted
 *   again for that key until the clock moves;
 * - a skip or a refusal from an earlier night → the next night tries again:
 *   neither burnt an attempt, so neither escalates;
 * - no record → a drive, until the cap is reached; past it, deferred.
 */
export function planRedrive(input: {
  findings: readonly RedriveFinding[];
  attempts: readonly RedriveAttempt[];
  /** The UTC night this run belongs to, `YYYY-MM-DD`. */
  tonight: string;
  cap?: number;
}): RedrivePlan {
  const cap = input.cap ?? REDRIVE_CAP;
  const prior = new Map<string, RedriveAttempt>();
  for (const attempt of input.attempts) {
    prior.set(redriveKey(attempt), attempt);
  }
  const sends: RedriveKey[] = [];
  const escalations: RedriveEscalation[] = [];
  const already: RedrivePlan["already"] = [];
  const deferred: RedriveKey[] = [];
  for (const finding of orderedFindings(input.findings)) {
    const key = redriveKeyOf(finding);
    const record = prior.get(redriveKey(key));
    if (record?.night === input.tonight) {
      already.push({ ...key, outcome: record.outcome });
      continue;
    }
    if (record?.outcome === "sent" || record?.outcome === "escalated") {
      escalations.push({ ...key, attemptedOn: record.night });
      continue;
    }
    if (sends.length >= cap) {
      deferred.push(key);
      continue;
    }
    sends.push(key);
  }
  return { sends, escalations, already, deferred, cap };
}

/**
 * The ledger tonight leaves behind.
 *
 * Pruned first: a key tonight's findings no longer hold is dropped, so the
 * description does not grow on merge requests nobody reads any more. Dropping a
 * key can cost it one further drive later; it can never cause an escalation,
 * because the record that escalates is the one that survived.
 *
 * An escalation already written is left exactly as it was: escalation lives in
 * the description and the trace, not in a nightly comment, and rewriting the
 * same judgement every night would make every night a description write. A
 * `sent` record from an earlier night becomes tonight's escalation.
 */
export function nextAttempts(input: {
  previous: readonly RedriveAttempt[];
  findings: readonly RedriveFinding[];
  plan: RedrivePlan;
  results: readonly RedriveResult[];
  tonight: string;
}): RedriveAttempt[] {
  const held = new Set(
    input.findings.map((finding) => redriveKey(redriveKeyOf(finding))),
  );
  const byKey = new Map<string, RedriveAttempt>();
  for (const attempt of input.previous) {
    const key = redriveKey(attempt);
    if (held.has(key)) byKey.set(key, attempt);
  }
  for (const escalation of input.plan.escalations) {
    const key = redriveKey(escalation);
    if (byKey.get(key)?.outcome === "escalated") continue;
    byKey.set(key, {
      iid: escalation.iid,
      role: escalation.role,
      statusLabel: escalation.statusLabel,
      clockAt: escalation.clockAt,
      night: input.tonight,
      outcome: "escalated",
    });
  }
  for (const result of input.results) {
    const reason = result.outcome === "sent" ? undefined : result.reason;
    byKey.set(redriveKey(result), {
      iid: result.iid,
      role: result.role,
      statusLabel: result.statusLabel,
      clockAt: result.clockAt,
      night: input.tonight,
      outcome: result.outcome,
      ...(reason ? { reason } : {}),
    });
  }
  return [...byKey.values()].sort(attemptOrder);
}

function attemptOrder(a: RedriveAttempt, b: RedriveAttempt): number {
  return a.iid - b.iid ||
    a.role.localeCompare(b.role) ||
    a.statusLabel.localeCompare(b.statusLabel) ||
    a.clockAt.localeCompare(b.clockAt);
}

/**
 * One field of a ledger entry.
 *
 * Commas and semicolons separate entries, a newline breaks the single-line HTML
 * comment this rides in, and `>` can end it early — a refusal reason is runtime
 * text, so it is the one field that needs this.
 */
function field(text: string): string {
  return text
    .replace(/[\r\n,;>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

/** The entries, `; `-joined, one CSV line each. Empty for an empty ledger. */
export function formatAttempts(attempts: readonly RedriveAttempt[]): string {
  return [...attempts].sort(attemptOrder).map((attempt) =>
    [
      String(attempt.iid),
      field(attempt.role),
      field(attempt.statusLabel),
      field(attempt.clockAt),
      field(attempt.night),
      attempt.outcome,
      attempt.reason ? field(attempt.reason) : "",
    ].join(",")
  ).join(" ; ");
}

const ATTEMPTS_PREFIX = "<!-- attempts:";

/**
 * The HTML marker a description carries for the re-drive ledger, terminator
 * included. Its own marker beside the lane list and the merged-with-status list,
 * because a reader comparing two nights wants each fact on its own.
 */
export function attemptsMarker(attempts: readonly RedriveAttempt[]): string {
  return `${ATTEMPTS_PREFIX}${formatAttempts(attempts)} -->`;
}

/**
 * The ledger a description carries, or none.
 *
 * A description written before this shipped has no marker, which reads as "no
 * attempts" rather than as an unjudged history: the first night after it ships
 * drives every finding once. A malformed entry is dropped the same way, since a
 * line this module cannot read cannot be allowed to suppress a wake.
 */
export function readAttempts(
  description: string | null | undefined,
): RedriveAttempt[] {
  if (!description) return [];
  const start = description.indexOf(ATTEMPTS_PREFIX);
  if (start < 0) return [];
  const end = description.indexOf(" -->", start);
  if (end < 0) return [];
  const body = description.slice(start + ATTEMPTS_PREFIX.length, end);
  const attempts: RedriveAttempt[] = [];
  for (const entry of body.split(";")) {
    const parts = entry.split(",").map((part) => part.trim());
    if (parts.length < 6) continue;
    const [iid, role, statusLabel, clockAt, night, outcome] = parts;
    const id = Number(iid);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (!role || !statusLabel || !clockAt || !night) continue;
    if (outcome !== "sent" && outcome !== "skipped" && outcome !== "refused" &&
      outcome !== "escalated") {
      continue;
    }
    const reason = parts.slice(6).join(",").trim();
    attempts.push({
      iid: id,
      role,
      statusLabel,
      clockAt,
      night,
      outcome,
      ...(reason ? { reason } : {}),
    });
  }
  return attempts.sort(attemptOrder);
}

/** The trace line for one entry a reader can act on. */
function outcomeText(attempt: RedriveAttempt): string {
  if (attempt.outcome === "sent") return "sent";
  if (attempt.outcome === "escalated") return "needs a person";
  return attempt.reason
    ? `${attempt.outcome}: ${attempt.reason}`
    : attempt.outcome;
}

/**
 * The ledger's human lines: what was tried, and what the answer was.
 *
 * The marker is the comparison key and stays out of the digest that decides
 * whether the issue gets a comment; these lines are for the person reading the
 * description.
 */
export function attemptLines(attempts: readonly RedriveAttempt[]): string[] {
  return [...attempts].sort(attemptOrder).map((attempt) =>
    `!${attempt.iid} \`${attempt.statusLabel}\` ${attempt.role} set ` +
    `${attempt.clockAt}, ${attempt.night}: ${outcomeText(attempt)}`
  );
}

/** One line per decision a reader should see before the summary. */
export function reportRedrivePlan(
  plan: RedrivePlan,
  out: (line: string) => void,
): void {
  for (const escalation of plan.escalations) {
    out(
      `redrive !${escalation.iid} ${escalation.statusLabel} ${escalation.role}` +
        ` escalated: attempted ${escalation.attemptedOn}, needs a person`,
    );
  }
  for (const key of plan.already) {
    // "Attempted" is exact for a drive or an escalation; a skip or a refusal
    // this night handled the key without attempting it, and the line says which.
    const how = key.outcome === "sent" || key.outcome === "escalated"
      ? "already attempted tonight"
      : `already handled tonight (${key.outcome})`;
    out(`redrive !${key.iid} ${key.statusLabel} ${key.role} ${how}`);
  }
  for (const key of plan.deferred) {
    out(
      `redrive !${key.iid} ${key.statusLabel} ${key.role}` +
        ` deferred: cap of ${plan.cap} reached`,
    );
  }
}

export type RedriveCounts = {
  driven: number;
  skipped: number;
  escalated: number;
  deferred: number;
  /** Drivers the relay refused, or never answered. */
  refused: number;
  /** Findings a run tonight already handled. */
  already: number;
};

/** What the night did, counted, so a trace says more than "it ran". */
export function redriveCounts(
  plan: RedrivePlan,
  results: readonly RedriveResult[],
): RedriveCounts {
  const count = (outcome: RedriveResult["outcome"]) =>
    results.filter((result) => result.outcome === outcome).length;
  return {
    driven: count("sent"),
    skipped: count("skipped"),
    escalated: plan.escalations.length,
    deferred: plan.deferred.length,
    refused: count("refused"),
    already: plan.already.length,
  };
}

/**
 * The night's one summary line.
 *
 * `driven` counts accepted wakes, and `refused` says how many of the night's
 * drivers never became one — a refused request burns no escalation, so it is a
 * separate number rather than folded into the driven or the skipped.
 */
export function redriveSummaryLine(counts: RedriveCounts): string {
  return `redrive: driven=${counts.driven} skipped=${counts.skipped}` +
    ` escalated=${counts.escalated} deferred=${counts.deferred}` +
    ` refused=${counts.refused} already=${counts.already}`;
}

/** The route a re-drive request is sent to, relative to the relay base. */
export const REDRIVE_PATH = "/api/redrive";

/**
 * Where the re-drive is sent, from the one URL the group already carries.
 *
 * `KIT_WEBHOOK_URL` is a hook URL (`https://relay.example/hooks/gitlab`), and a
 * child project may override it, so the base is that value up to `/hooks/`. A
 * value with no `/hooks/` segment is "cannot act" rather than a guess at the
 * host: sending a session-creating request to whatever answered is not a guess
 * worth making.
 */
export function redriveEndpoint(hookUrl: string | undefined): string | null {
  const value = (hookUrl ?? "").trim();
  const marker = "/hooks/";
  const at = value.indexOf(marker);
  if (at <= 0) return null;
  const base = value.slice(0, at);
  if (!/^https?:\/\//.test(base)) return null;
  return `${base}${REDRIVE_PATH}`;
}

export type RedriveAnswer =
  | { outcome: "sent" }
  | { outcome: "skipped" | "refused"; reason: string };

/**
 * How long one request may wait for the relay's answer.
 *
 * The route answers before it dispatches, so this covers the guard reads only —
 * the merge request, its label events, the project path and the session state —
 * and never a session create. It is deliberately below Cloudflare's ~100 s
 * origin timeout: the relay is proxied, and a budget above that would turn a
 * slow guard read into a 524 with no body instead of a refusal the ledger can
 * record. Sixty seconds is far above four reads.
 */
export const REDRIVE_TIMEOUT_MS = 60_000;

/**
 * Ask the relay to re-drive one key.
 *
 * The request names project, merge request and role only: the relay composes the
 * prompt from what it reads itself, so the holder of a webhook token cannot put
 * words in a role's mouth. `sent` is the relay's word for "taken": it answers
 * before it dispatches, so the answer cannot be held past an origin timeout by a
 * cold session create. Every failure — unknown token, a person on the merge
 * request, a live session, an unreadable read, an unreachable relay, no answer at
 * all — is a refusal or a skip, which the caller records as a line and retries
 * tomorrow rather than counting as an attempt.
 */
export async function requestRedrive(input: {
  endpoint: string;
  token: string;
  projectId: string;
  key: Pick<RedriveKey, "iid" | "role">;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<RedriveAnswer> {
  const doFetch = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? REDRIVE_TIMEOUT_MS;
  let response: Response;
  try {
    response = await doFetch(input.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitlab-token": input.token,
      },
      body: JSON.stringify({
        projectId: input.projectId,
        mrIid: input.key.iid,
        role: input.key.role,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return {
      outcome: "refused",
      reason: `relay unreachable (${errorMessage(error).slice(0, 120)})`,
    };
  }
  let body: { outcome?: unknown; reason?: unknown } = {};
  try {
    body = await response.json() as { outcome?: unknown; reason?: unknown };
  } catch {
    // A relay that answers with no JSON answered nothing useful; the status is
    // the whole of what it said.
  }
  const reason = typeof body.reason === "string" && body.reason.trim()
    ? body.reason.trim()
    : `HTTP ${response.status}`;
  if (!response.ok) return { outcome: "refused", reason };
  if (body.outcome === "sent") return { outcome: "sent" };
  if (body.outcome === "skipped") return { outcome: "skipped", reason };
  return { outcome: "refused", reason };
}
