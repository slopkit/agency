/** The part of `scripts/test-pile.sh` that plays the model and looks at the result. */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The address is part of the image, see `scripts/test-pile.sh`. */
const MODEL_PORT = 47118;
const PATIENCE_MS = Number(process.env["PATIENCE_MS"] ?? 6 * 60_000);

type Json = Record<string, any>;
type Call = { name: string; arguments: Json };
/** What a prompt says about the Turn. */
type Turn = { stage: string; round: number; skill: string; path: string; branch: string; url: string };

const need = (name: string): string => process.env[name] ?? assert.fail(`${name} is missing; run scripts/test-pile.sh`);
const dir = mkdtempSync(join(tmpdir(), "agency-pile-"));
const children: ChildProcess[] = [];
const said = new Map<string, string>();

function start(name: string, program: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(program, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  said.set(name, "");
  for (const out of [child.stdout, child.stderr]) {
    out.on("data", (chunk) => said.set(name, `${said.get(name)}${chunk}`));
  }
  children.push(child);
  return child;
}

async function run(program: string, args: string[], env: NodeJS.ProcessEnv, input = "", cwd = dir): Promise<string> {
  const child = spawn(program, args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  child.stdin.end(input);
  const [code] = await once(child, "close");
  assert.equal(code, 0, `${program} ${args.join(" ")}\n${out}\n${err}`);
  return out;
}

async function until<T>(what: string, look: () => Promise<T | undefined>, patience = PATIENCE_MS): Promise<T> {
  const end = Date.now() + patience;
  for (;;) {
    const found = await look();
    if (found !== undefined) return found;
    assert.ok(Date.now() < end, `waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function freePort(): Promise<number> {
  const socket = createSocket().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as AddressInfo;
  socket.close();
  return port;
}

// The model. A prompt names its Stage and round, and this is what each does.

const shell = (command: string): Call => ({ name: "shell", arguments: { command, description: "a step" } });
/** Pile's tools, the way OpenCode offers them. */
const pile = (tool: string, given: Json): Call => ({
  name: "execute",
  arguments: { code: `return await tools["pile"].${tool}(${JSON.stringify(given)})` },
});
const finish = (verdict: string, outcome: string): Call => pile("finish_stage", { verdict, outcome });
const clone = (t: Turn) => shell(`test -d shop || git clone -q ${t.url} shop; cd shop && git fetch -q origin && (git switch -q ${t.branch} 2>/dev/null || git switch -qc ${t.branch}) && (git merge -q --ff-only origin/${t.branch} 2>/dev/null || true)`);
const push = (t: Turn, change: string, message: string) =>
  shell(`cd shop && ${change} && git add -A && git -c user.name=a -c user.email=a@example.test commit -qm '${message}' && git push -q origin ${t.branch}`);
const read = (t: Turn) => shell(`cd shop && git diff origin/main...origin/${t.branch}`);

const PLAY: Record<string, (t: Turn) => Call[]> = {
  "Plan 1": () => [finish("passed", "The basket shows the total with tax. Criterion: two items of 10 show 24.60.")],
  "Build 1": (t) => [clone(t), push(t, "echo 'total = 20' > total.txt", "Show the total"), finish("passed", "As planned.")],
  "Review 1": (t) => [clone(t), read(t), finish("returned", "**Mandatory** total.txt:1 leaves out the tax.")],
  "Build 2": (t) => [clone(t), push(t, "echo 'total = 24.60' > total.txt", "Add the tax"), finish("passed", "Fixed: the tax is in.")],
  "Review 2": (t) => [clone(t), read(t), finish("passed", "No findings.")],
  "Test 1": (t) => [
    clone(t),
    shell("grep -qx 'total = 24.60' shop/total.txt"),
    pile("add_artifact", { name: "total.txt", detail: "The total of two items", media_type: "text/plain", text: "total = 24.60" }),
    // The program for the shell, with the token of the Turn.
    shell('pile check environments --thread "$PILE_THREAD" && pile thread artifact add shop/total.txt --name by-hand.txt'),
    finish("passed", "Every criterion holds."),
  ],
  "Docs 1": (t) => [clone(t), push(t, "echo '- A new column' >> CHANGELOG.md", "Changelog"), finish("passed", "A line in the changelog.")],
  "Docs review 1": (t) => [clone(t), read(t), finish("returned", "**Mandatory** CHANGELOG.md names a column nobody sees.")],
  "Docs 2": (t) => [
    clone(t),
    push(t, "sed -i 's/A new column/The basket shows the total with tax/' CHANGELOG.md", "Say what users see"),
    finish("passed", "Fixed."),
  ],
  "Docs review 2": (t) => [clone(t), read(t), finish("passed", "No findings.")],
};

const played: string[] = [];
const results: string[] = [];
const unknown: string[] = [];
/** What stands in the Thread, once there is one. */
let log: () => Promise<Json[]> = () => Promise.resolve([]);

const textOf = (message: Json): string =>
  Array.isArray(message.content)
    ? message.content.map((part: Json) => part.text ?? "").join("\n")
    : String(message.content ?? "");

function turnOf(prompt: string): Turn | undefined {
  const stage = /^## Your Stage: (.+) \(round (\d+)\)$/m.exec(prompt);
  const skill = /Use the skill `([a-z-]+)`/.exec(prompt);
  const repo = /^- (\S+): `(\S+)` from (\S+?)(?:\.? |$)/m.exec(prompt);
  if (!stage || !skill || !repo) return undefined;
  return { stage: stage[1]!, round: Number(stage[2]), skill: skill[1]!, path: repo[1]!, branch: repo[2]!, url: repo[3]!.replace(/\.$/, "") };
}

function answer(question: Json): Call | undefined {
  const messages: Json[] = question.messages;
  if (!question.tools?.length) return undefined;
  const at = messages.map((m) => m.role === "user" && turnOf(textOf(m)) !== undefined).lastIndexOf(true);
  if (at < 0) return undefined;
  const turn = turnOf(textOf(messages[at]!))!;
  const name = `${turn.stage} ${turn.round}`;
  const done = messages.slice(at).filter((m) => m.role === "tool");
  if (done.length > 0) results.push(`${name}: ${textOf(done.at(-1)!).slice(0, 400)}`);
  if (!PLAY[name]) {
    unknown.push(name);
    return undefined;
  }
  // As the prompt says: the Stage's skill comes first.
  const calls = [{ name: "skill", arguments: { id: turn.skill } }, ...PLAY[name](turn)];
  if (done.length === 0) played.push(name);
  return calls[done.length];
}

const model = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const question = JSON.parse(body) as Json;
    const call = answer(question);
    const chunk = (choice: Json, more: Json = {}) =>
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "one", choices: [{ index: 0, ...choice }], ...more })}\n\n`;
    const delta = call
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${Math.random().toString(36).slice(2)}`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        }
      : { role: "assistant", content: "Done." };
    // A real one thinks longer; with no time at all two calls look like one.
    setTimeout(() => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        chunk({ delta, finish_reason: null }) +
          chunk({ delta: {}, finish_reason: call ? "tool_calls" : "stop" }, { usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }) +
          "data: [DONE]\n\n",
      );
    }, 150);
  });
});

async function test(): Promise<void> {
  model.listen(MODEL_PORT, "127.0.0.1");
  await once(model, "listening");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // Nothing of the person who runs this reaches a program.
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, ".config"),
    GIT_CONFIG_GLOBAL: join(dir, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    PILE_TOKEN_STORE: "file",
    DO_NOT_TRACK: "1",
    NO_COLOR: "1",
  };
  writeFileSync(join(dir, ".gitconfig"), "[user]\n\tname = Mia\n\temail = mia@example.test\n[init]\n\tdefaultBranch = main\n");
  writeFileSync(join(bin, "pile"), `#!/bin/sh\nexec "${need("PILE_BIN")}" "$@"\n`);
  chmodSync(join(bin, "pile"), 0o755);

  // Rig, with a token for the image of each role.
  const rigUrl = `http://127.0.0.1:${await freePort()}`;
  const rigEnv = {
    ...env,
    RIG_DATA_DIR: join(dir, "rig"),
    RIG_RUNTIME_TOKEN: "administrator",
    RIG_RUNTIME_PORT: new URL(rigUrl).port,
    RIG_RUNTIME_PLAIN: "1",
  };
  const images = readdirSync(need("RIG_AGENTS")).map((file) => file.replace(/\.rig$/, ""));
  for (const image of images) await run(need("RIG_BIN"), ["agent", "import", join(need("RIG_AGENTS"), `${image}.rig`)], rigEnv);
  start("rig", need("RIG_RUNTIME_BIN"), [], rigEnv);
  const up = (url: string) => async () => ((await fetch(url).catch(() => undefined)) ? true : undefined);
  await until("Rig", up(rigUrl), 60_000);
  const mint = ["token", "mint", "--runtime", rigUrl, "--label", "pile", ...images.flatMap((image) => ["--agent", image])];
  for (const scope of ["session:create", "acp", "upload"]) mint.push("--scope", scope);
  const rigToken = /rigjwt1\.\S+/.exec(await run(need("RIG_BIN"), mint, rigEnv));
  assert.ok(rigToken, "rig token mint printed no token");
  writeFileSync(join(dir, "rig-token"), rigToken[0]);

  // Pile, with one Organisation and one repository.
  const url = `http://127.0.0.1:${await freePort()}`;
  writeFileSync(join(dir, "pile.toml"), `[rig]\nurl = "${rigUrl}"\ntoken = "file:${join(dir, "rig-token")}"\n`);
  const pileEnv = {
    ...env,
    DATABASE_URL: need("DATABASE_URL"),
    PILE_URL: url,
    PILE_LISTEN: new URL(url).host,
    PILE_DATA: join(dir, "pile"),
    PILE_CONFIG: join(dir, "pile.toml"),
  };
  start("pile", need("PILE_BIN"), ["serve"], pileEnv);
  await until("Pile", up(`${url}/health`), 60_000);
  const code = /#(\S+)/.exec(await run(need("PILE_BIN"), ["sign-in-link"], pileEnv))![1]!;
  const signedIn = await fetch(`${url}/sign-in/link`, {
    method: "POST",
    redirect: "manual",
    headers: { origin: url },
    body: new URLSearchParams({ code }),
  });
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const api = async (method: string, path: string, body?: Json): Promise<any> => {
    const answered = await fetch(`${url}/api/${path}`, {
      method,
      headers: { cookie, origin: url, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await answered.text();
    assert.ok(answered.ok, `${method} ${path}: ${answered.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  await api("POST", "orgs", { slug: "acme", name: "Acme" });
  const token = await api("POST", "acme/tokens", { name: "test", scope: { level: "admin", repos: null, manage: true, release: true } });
  await run("pile", ["login", url, "--with-token"], env, `${token.secret}\n`);
  await run("pile", ["repo", "create", "tools/shop"], env);
  await run("pile", ["clone", "acme/tools/shop", "shop"], env);
  const shop = join(dir, "shop");
  writeFileSync(join(shop, "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n\n");
  const git = (...args: string[]) => run("git", args, env, "", shop);
  await git("checkout", "-q", "-B", "main");
  await git("add", ".");
  await git("commit", "-qm", "The shop");
  await git("push", "-q", "origin", "main");

  // Agency, as docs/pile.md says. A second time it changes nothing.
  const install = () => run("bash", [join(import.meta.dirname, "pile-install.sh"), "--org", "acme", "--tag", "local"], env);
  console.log(await install());
  const again = await install();
  assert.equal(again.match(/is there already/g)?.length, 6, again);
  const agents: Json[] = await api("GET", "acme/agents");
  const templates: Json[] = await api("GET", "acme/workflows");
  const template = templates.find((t) => t.name === "agency");
  assert.ok(template?.workflow, JSON.stringify(template));

  // One Thread, from what a person writes to landed code.
  const repo = ((await api("GET", "acme/repos")) as Json[]).find((r) => r.path === "tools/shop")!;
  const project = ((await api("GET", "acme/projects")) as Json[]).find((p) => p.repos.includes(repo.id))!;
  const { id } = await api("POST", "acme/threads", {
    project: project.id,
    text: "The basket should show the total with tax.",
    repos: [repo.id],
    workflow: "agency",
  });
  const look = () => api("GET", `acme/threads/${id}`);
  log = () => api("GET", `acme/threads/${id}/entries`);
  let shown = "";
  const view: Json = await until("the landing", async () => {
    const v = await look();
    const now = `${v.headline} (${v.stages.map((s: Json) => `${s.stage} ${s.status} ${s.round}`).join(", ")})`;
    if (now !== shown) console.log((shown = now));
    assert.deepEqual(v.asks, [], `it asks: ${JSON.stringify(v.asks)}\n${results.slice(-6).join("\n")}`);
    return v.repos[0]?.landed ? v : undefined;
  });

  assert.deepEqual(played, Object.keys(PLAY), "every Stage once per round, in this order");
  assert.deepEqual(unknown, []);
  const skills = results.filter((r) => r.includes('<skill_content name="stage-'));
  assert.equal(skills.length, played.length, `every Turn read its skill:\n${results.join("\n")}`);
  // Each Stage was worked on by the agent that owns it.
  const nameOf = new Map(agents.map((a) => [a.id, a.name]));
  const entries: Json[] = await api("GET", `acme/threads/${id}/entries`);
  // Landing is Pile's own work, in the name of whoever ended the Stage before.
  const ended = entries.filter((e) => e.kind === "stage_ended" && e.stage !== "land");
  assert.equal(ended.length, played.length, JSON.stringify(entries));
  for (const e of ended) {
    const owner: string | undefined = template.workflow.stages.find((s: Json) => s.id === e.stage)?.owner;
    assert.equal(`agent:${nameOf.get(e.actor.agent)}`, owner, JSON.stringify(e));
  }
  assert.ok(view.artifacts.some((a: Json) => a.name === "total.txt"), "the tester's Artifact");
  assert.ok(view.artifacts.some((a: Json) => a.name === "by-hand.txt"), `the one sent with \`pile\`:\n${results.join("\n")}`);
  await git("fetch", "-q", "origin");
  assert.equal(await git("show", "origin/main:total.txt"), "total = 24.60\n");
  assert.match(await git("show", "origin/main:CHANGELOG.md"), /The basket shows the total with tax/);
  console.log(`landed after ${played.length} Turns: ${played.join(", ")}`);
}

/** Rig's packages may not be written, so not deleted either. */
function writable(at: string): void {
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    chmodSync(join(at, entry.name), 0o755);
    writable(join(at, entry.name));
  }
}

try {
  await test();
} catch (error) {
  for (const [name, text] of said) console.error(`--- ${name}:\n${text.slice(-6000)}`);
  const entries = await log().catch(() => []);
  console.error(`--- the Thread:\n${entries.slice(-12).map((e) => JSON.stringify(e).slice(0, 600)).join("\n")}`);
  console.error(`--- the last tool results:\n${results.slice(-8).join("\n")}`);
  throw error;
} finally {
  for (const child of children) {
    child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
  model.closeAllConnections();
  model.close();
  writable(dir);
  rmSync(dir, { recursive: true, force: true });
}
