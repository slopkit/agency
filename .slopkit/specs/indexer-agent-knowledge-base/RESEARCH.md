---
title: Indexer research: codebase maps, decision memory, CI health docs
kind: research
spec: SPEC.md
---

Compiled 2026-11-20. Star counts from the GitHub API that day. Vendor claims are labelled; popular-but-unproven tools are called out.

# Indexer agent research: codebase maps, decision memory, CI health docs

Scope: a periodic, per-repo "indexer" agent in a self-hosted GitLab multi-repo agent system (Node/Bun,
LLM agents with grep/glob), writing to a per-project wiki. Compiled 2026-11-20; star counts from the
GitHub API that day.

**Bias warning.** Much of the evidence below is vendor-published — Cursor, Augment, Sourcegraph, Zep,
Mem0, Letta and every "code graph" startup publish numbers favouring themselves, and independent
reproductions land 20-40 points lower (§B). Vendor claims are labelled; popular-but-unproven tools are
called out explicitly.

---

## TL;DR verdicts

| Question | Verdict | Confidence |
|---|---|---|
| Semantic/vector index for code? | No. Symbol map + grep. Revisit only for conceptual queries on a huge monorepo | High |
| Codebase index tool | tree-sitter `tags.scm` (aider's method) or `universal-ctags`, rendered to Markdown | High |
| SCIP / Glean / Kythe | No. Precise, but a platform program, no text output, thin adoption | High |
| Whole-repo dump (repomix) as the artifact | No as the durable page; yes as an occasional one-shot | High |
| Decision capture | Mine MR bodies + commits + agent transcripts; never ADR folders alone | High |
| LLM-extracted decisions, trusted | No — extract as *proposals* with evidence spans | Medium-High |
| LLM-driven update/delete of memory | No. Append, mark superseded, re-verify on read | High |
| Memory framework (mem0/Letta/Zep) | No. Markdown + grep + git is competitive and auditable | Medium |
| "Known issues" doc | Real pattern, but industry calls it quarantine + failure issues | Medium-High |
| Auto-generated architecture diagrams | No. Emit import edges; never let an LLM draw the architecture | High |

---

## A. Codebase indexing

### Recommendation

Two artifacts, deterministic, text:

1. **Symbol skeleton map** — one page per project: file tree with per-file symbols
   (`path:line  kind  name(signature)`), module edges from imports, entry points, test dirs — capped to a
   token budget (aider defaults to 1k tokens for the whole map).
2. **Grep** — the retrieval engine. The map is a *cold-start primer* for an agent with no working tree
   in front of it, not a search index.

Tool: tree-sitter with per-language `tags.scm` queries, as aider does it. Node bindings exist, so it
drops into Bun with no binary dependency. `universal-ctags` (7.3k stars, maintained) is the fallback if
you want one battle-tested binary and can live without signatures — aider replaced ctags with
tree-sitter precisely because ctags gave no call signatures and needed a manual install.

### Evidence

- Aider's map is the most-copied prior art and is documented: tree-sitter for definitions/references, a
  file-dependency graph, **personalised PageRank** seeded from files/identifiers in the chat, truncated
  to a token budget by binary search. <https://aider.chat/docs/repomap.html> ·
  <https://aider.chat/2023/10/22/repomap.html> (aider: 50.2k stars.)
- Best single data point for *symbol map over embedding index*: an exploratory study of seven agents on
  one repo found Aider's graph-ranked AST map used **8.5–13k tokens** for the task, vs 29.4k for Cursor's
  hybrid semantic index and 108–117k for Claude Code's grep loop. Caveat: n=1 task, one 50k-line repo,
  different models underneath. <https://www.preprints.org/manuscript/202510.0924>
- Anthropic tried it and walked away. Boris Cherny: "Early versions of Claude Code used RAG + a local
  vector db, but we found pretty quickly that agentic search generally works better. It is also simpler
  and doesn't have the same issues around security, privacy, staleness, and reliability." A Claude
  engineer in the same thread: "agentic search outperformed [it] by a lot, and this was surprising."
  <https://vadim.blog/claude-code-no-indexing/> (quotes the HN thread and the Latent Space episode.)
- Anthropic's Agent SDK guidance: "Semantic search is usually faster than agentic search, but less
  accurate, more difficult to maintain, and less transparent… we suggest starting with agentic search."
  <https://jacar.es/en/code-agents-without-vector-search/>
- Sourcegraph frames ctags/tree-sitter as *search-based* navigation and compiler-frontend indexers as
  *precise* navigation — the cheap tier is a legitimate product tier, not a hack.
  <https://sourcegraph.com/blog/announcing-scip>
- Determinism is an explicit indexer requirement: hash-map iteration order breaks golden tests, hence
  `scip snapshot`. <https://sourcegraph.com/docs/code-navigation/writing-an-indexer> Sort the output,
  then hash it.
- Incremental update is cheap and well-understood: aider caches tags per file by mtime in SQLite; Cursor
  uses a Merkle tree of file+directory hashes and caches embeddings by chunk content
  <https://cursor.com/blog/secure-codebase-indexing>; Sweep keys chunks by sha256 with ~99% cache hits
  per merged PR <https://github.com/sweepai/sweep/blob/main/docs/pages/blogs/search-infra.mdx>.

### Counter-argument

The anti-index consensus is narrower than it looks: it is about *agentic sessions with a working tree*,
not about durable artifacts read later by a different agent.

- Cursor measured **+12.5% answer accuracy** (6.5–23.5% by model) and +2.6% code retention on repos over
  1k files after adding semantic search to an agent that already had grep: "Semantic search is currently
  necessary to achieve the best results, especially in large codebases."
  <https://cursor.com/blog/secure-codebase-indexing>
- A vendor benchmark found pure vector search degrades "quickly on codebases over 50K lines" while
  agentic search stays accurate on 10M+ lines — at 2–5 minutes and >$0.80 per search.
  <https://www.usejolt.ai/blog/large-codebase-search-benchmark>
- A retrieval-only SWE-bench harness reports top-10 file recall of 76.8% for an index vs 47.0% for
  grep-then-read, at 224 vs 15,491 median tokens to the first correct file — then finds *identical*
  end-task accuracy (92.0% vs 92.0%) for a strong agent. The honest shape: an index saves reads, not
  correctness. Self-published by the tool's maker. <https://semlith.com/docs/guides/claude-code-grep-vs-semantic-search>
- Grep's real weakness is vocabulary mismatch (`max_content_length` is not findable by "upload big").
  Free mitigation: have the LLM propose 5-10 search terms — keyword expansion ~10x'd retrieval in a small
  public test. <https://www.nuss-and-bolts.com/p/on-the-lost-nuance-of-grep-vs-semantic>

**Popular but weakly-adopted (avoid):**

| Tool | Stars | Reality |
|---|---|---|
| Kythe | 2,130 | US team laid off April 2024, replaced by a maintenance team <https://en.wikipedia.org/wiki/Kythe> |
| Glean (Meta) | 1,445 | Internal integrations (LSP, review UI) explicitly not open-sourced; maintainer on HN: "the lack of open source integrations are the main barrier for external adoption" <https://news.ycombinator.com/item?id=42568516> |
| SCIP | 891 (`scip-typescript` 123) | Good, but the value is the Sourcegraph upload path; standalone you get a protobuf to render yourself |
| code-graph-rag | 5,394 | A graph-RAG *application* (DB + LLM per query), not a library; no independent benchmarks found |

---

## B. Distilled knowledge / decision memory

### Recommendation

One `decisions.md` page per project, append-mostly, strict schema:

```
- D-0042 (2026-03-11) Migrated rule engine to Rust, dropped TS rules
  why: 40x throughput on 50k-line inputs; TS engine hit a GC cliff
  rejected: incremental TS optimisation (see MR !812 discussion)
  governs: crates/rules/**, packages/rules-ts/** (deleted)
  evidence: <MR permalink>, <session id>   status: active   verified: 2026-11-20
```

Three rules do most of the work:

1. **Git is the changelog.** Never record *what* changed — record what was *rejected* and *why*. A
   practitioner deleted his own `progress.md` after measuring that 18 of his last 41 commits touched the
   memory bank and half changed nothing else. "Git records what changed but it's blind to what you
   decided not to do… that 'don't re-litigate' content is the most valuable thing in the whole bank."
   <https://danhopwood.com/posts/the-memory-bank-framework>
2. **Supersede, never delete.** The old entry keeps its date and gains `superseded-by: D-0051`. This is
   Zep/Graphiti's bi-temporal model: `t_valid`/`t_invalid` on the fact, `t'_created`/`t'_expired` on
   ingestion, contradiction resolved by *invalidating* the older edge, not removing it.
   <https://arxiv.org/abs/2501.13956>
3. **Re-verify on read.** Each entry carries a `verify:` (a path that must exist, a command that must
   pass, a symbol that must resolve) which the periodic run executes. Failure demotes to `status: stale`;
   nothing is silently deleted.

### Evidence

- **ADRs are a rounding error as a capture channel.** An MSR study found 921 GitHub repositories with
  *any* ADR against >100M public repos; ~50% of those hold only 1-5 ("tried but not definitively
  adopted"); only 47 (5%) have >20. Nygard's template dominates at ~75%, largely because adr-tools
  defaults to it. <https://doi.org/10.1109/access.2023.3287654>
- Where decisions *actually* live, across 190 popular repos: 10,339 decisions, of which ADR files held
  **~1%** (60). PR descriptions: 154 repos / 2,743 decisions. Commit messages: 163 / 881. Vendor data
  (repowise, which sells the extractor), unconfirmed by maintainers — but the *ratio* is the point, and
  it matches the MSR result. <https://repowise.dev/blog/engineering/where-architecture-decisions-live>
- Extraction is feasible but not trustworthy unaided. Kantara (Dhaouadi/Oakes/Famelis, PACMSE 2025) gets
  92%/90% accuracy classifying decision/rationale sentences **in-domain** on Linux OOM-killer data, at
  human-comparable precision/recall — but cross-project F1 falls to 0.70/0.75, English-only, assuming
  one-sentence rationale in the commit message. <https://dl.acm.org/doi/10.1145/3729383>
- Mining tools exist and are all young: `dArch` <https://github.com/rjspence3/dArch>, `memex` (Action on
  merged PRs + a nudge comment when a PR looks like a decision but lacks rationale)
  <https://github.com/Jonasb8/memex>, Decision Guardian (rule-based: surface the matching ADR on a PR)
  <https://decision-guardian.decispher.com/>. No adoption evidence for any. Copy the *shape*: mine →
  attach evidence span → mark verified/fuzzy/unverified → tie to governed paths → age it when they change.
- **Files + grep is competitive with memory frameworks.** Letta put a LoCoMo history in a plain file
  with `grep`/`search_files`/`open` and scored **74.0%** with gpt-4o-mini, above Mem0's reported 68.5%
  for its best graph variant — arguing the benchmark itself is a weak proxy.
  <https://www.letta.com/blog/benchmarking-ai-agent-memory/>
- **Benchmarks don't reproduce.** An independent harness feeding only retrieved text to one fixed model
  got 37.0–57.6% across GoodMem/Letta/Mem0/LangMem/Zep, vs vendor headlines of 80-93%. Systems that call
  **no LLM at ingest** finished 1st and 3rd; the three that run extraction every turn finished
  2nd-last, 4th and last. <https://hamzashabbir.dev/article/agent-memory-mem0-vs-letta-vs-zep-vs-langmem-benchmark-2026>
- **LLM update/delete fails on contradiction specifically.** MemoryAgentBench FactConsolidation (feed
  facts, then contradict them): Mem0 **18%** single-step, **2%** multi-step; MemGPT 28%/3%; GPT-4o with
  full history in context 60%. "Conflict resolution remains a major challenge."
  <https://lowob.com/research/the-5-agent-memory-layers-worth-testing-and-how-to-test-them/>
- Mem0's paper specifies ADD/UPDATE/DELETE/NOOP chosen by tool call against top-10 similar memories
  <https://arxiv.org/abs/2504.19413>. Its **production v3 is reportedly ADD-only**, corrections moved to
  explicit API calls — third-hand, verify before citing, but it matches the failure above.
  <https://aiagentmemory.org/articles/mem0-building-production-ready-ai-agents/>
- **Context files don't do what people hope.** AGENTS.md is widespread (26.3% of 22,854 popular repos;
  59.6% of the most-starred) <https://arxiv.org/abs/2610.31715>, and the best evaluation finds context
  files **do not generally improve task success** while raising cost **>20%**: "repository overviews,
  although popular and recommended by model providers, are not helpful." Instructions are followed;
  overviews are dead weight. <https://arxiv.org/abs/2602.11988>
- Markdown+wikilinks memory works, with one known failure. Basic Memory (4.6k stars) is picked because it
  is human-readable, universally MCP-compatible, locally searchable, and wikilink-graphable — and the
  same practitioner reports: "basic-memory grows non-stop… I do not have a systematic pruning process",
  plus ~3-5k tokens injected before the first prompt.
  <https://arceapps.com/blog/persistent-memory-stack-implementation/>

### Counter-argument

- Where curated ADRs exist they are the highest-signal artifact available, and the template is validated:
  Nygard beat MADR on comprehension/usability/ease-of-adoption in a controlled experiment (n=33, p=0.002,
  Cliff's δ 0.64); arc42 and Tyree/Akerman were penalised for overhead.
  <https://arxiv.org/html/2604.27333> Don't invent a schema — use Nygard's five fields plus `governs`,
  `evidence`, `verify`.
- Mined decisions vary wildly in weight ("migrate to Pydantic v2 with a compatibility layer" vs "remove
  an unnecessary import") and none is maintainer-confirmed. Written as fact, that is a misinformation
  pipeline. Hence proposals + status, or don't ship it.
- Cline's hand-maintained memory bank scored 6/6 on updated facts *when perfectly maintained* — better
  than several automatic systems under maintenance lag. The cost is discipline, not design.
  <https://research.meetless.ai/methods/memory-bank>

---

## C. Known issues / CI health docs

### Recommendation

Real pattern, wrong name. Production systems use **typed quarantine metadata plus auto-filed failure
issues**, not prose. Copy that shape:

```
## KI-7  `bun test` hangs when DB is a stale tunnel   (opened 2026-08-02, last_verified 2026-11-20)
symptom: integration suite hangs at 0% for >10 min
cause:   kubectl-postgres-tunnel dies silently; DSN still resolves
fix:     restart tunnel, `bun run test:int`
verify:  <command that reproduces + expected failure signal>
source:  <pipeline URL>, <MR permalink>
```

The agent runs `verify:` each pass. Reproduces → bump `last_verified`. Does not reproduce → keep one more
run, then retire with the captured output as the reason. Re-verification *is* the pruning mechanism.

### Evidence

- GitLab is the best-documented instance at scale: weekly automated "top flaky test file" issues to the
  owning EM, a **24-hour** fix SLA escalating to a Sev-3 incident, then a quarantine MR with a **typed
  reason** — `:flaky`, `:bug`, `:stale`, `:broken`, `:waiting_on`, `:investigating`, `:test_environment`,
  `:dependency` — a **3-month** maximum, then an automatic deletion MR.
  <https://handbook.gitlab.com/handbook/engineering/testing/flaky-tests/> ·
  <https://docs.gitlab.com/development/testing_guide/quarantining_tests/>
- Classification is mechanical, not prose: flaky = failures over 3+ days, still active within 3; 
  master-broken = ≥30 incidents in 12h with 40%+ concentration, or 60+ absolute; data from ClickHouse
  over every test execution. <https://handbook.gitlab.com/handbook/engineering/testing/flaky-tests/>
- Expiry is what makes it work: quarantined tests are priced by *age* into team health scores, so parked
  debt is visible rather than free.
  <https://handbook.gitlab.com/handbook/engineering/infrastructure-platforms/developer-experience/development-health/test-health/>

### Counter-argument

- A prose "known issues" page has no literature and no tooling behind it — searching surfaces only
  flaky-test and incident processes. If you ship it you are inventing a format, so keep it minimal,
  machine-checkable and per-entry expirable, or it becomes the stale-docs problem it meant to solve (§D).
- "Pipelines as documentation" is not a pattern; no credible source uses that framing. Don't cite it.
- GitLab's 24h/3-month cycle is calibrated for a company whose product *is* the pipeline. Scale down to a
  periodic re-verify; don't pretend to their incident discipline.

---

## D. What else the agent should produce

Ranked by strength of evidence, not by how good it sounds.

**1. Build/test/deploy runbook + entry points (high value, low risk).** DORA's 2021 report names
documenting critical use cases and keeping docs updated as the practices that raise documentation
quality; quality docs teams are 2.4x more likely to have better delivery/operational performance, and
2022 puts the amplification at 34%→750% for CI. <https://dora.dev/capabilities/documentation-quality/> ·
<https://dora.dev/research/2021/dora-report/2021-dora-accelerate-state-of-devops-report.pdf> This is also
the one artifact the agent can *verify* instead of assert: run the commands, record exit codes. Caveat:
DORA 2023 found documentation quality has **no effect on software delivery performance** and only
amplifies other capabilities (trunk-based development 12.8x) — so don't promise DORA-metric gains.
<https://dora.dev/research/2023/dora-report/2023-dora-accelerate-state-of-devops-report.pdf>

**2. Ownership map (high value, as a pointer only).** The largest CODEOWNERS study (844k PRs, 10,287
designated owners) finds adoption sparse — 675 of 10,000 top repos — and behaviour barely different from
contribution-based owners; the measurable effect is that merge time and review effort grow more slowly
after adoption, and review work is *redistributed* toward declared owners rather than added. The median
repo names a single individual owner; 40% of files have one rule. <https://arxiv.org/html/2512.05551v3>
Separately, bus-factor-1 is the default in popular repos, and VCS-only estimates understate risk because
knowledge also flows through review and meetings (269 engineers, JetBrains).
<https://dl.acm.org/doi/10.1145/3510457.3513082> → Publish "who touched this, how concentrated, who
reviewed" as a **suggestion page**. Do not write CODEOWNERS: a bot assigning owners changes real people's
review load.

**3. Module dependency graph as Mermaid (medium, only if derived).** Deterministic import-edge extraction
is a fact and renders fine. LLM-authored architecture prose is not: the DeepWiki postmortem is the
clearest cautionary tale here — a maintainer's repo was documented with a non-existent VS Code extension
as the primary install method (the code existed, unpublished and broken): "It's so wrong in every section
I saw. The generated diagrams make no sense." <https://blopker.com/writing/12-deepwiki/> An OpenWrt
maintainer reports users filing bugs against DeepWiki's inventions, and notes the wiki is cached, not
regenerated on repo update, and cannot be removed.
<https://forum.openwrt.org/t/important-consideration-deepwiki-ai-generated-docs-may-contain-inaccuracies/249471>
Across 59 HN commenters: 31 recommend, 24 warn, 4 mixed. <https://hackerapproved.com/p/deepwiki/>

**4-6. Low priority, in order: glossary/domain model** (no measured outcome; justified only as the
cheapest fix for grep's vocabulary weakness), **test-to-source mapping** (plausible, unmeasured,
expensive to keep correct), **onboarding narrative** (most likely to be read as authoritative, least
likely to be verified — gate it behind the same evidence-span rules).

**Docs staleness is the argument for all of it being machine-maintained.** In the top-1000 GitHub
projects, 28.9% have at least one outdated reference to a code element that no longer exists; 3.9% of all
references are outdated; the average outdated reference has been wrong for **4.7 years**; 82.3% of
projects were outdated at some point. <https://arxiv.org/abs/2212.01479> And agents make it worse: 63.2%
of 29,669 AI-generated PRs change code without touching documentation.
<https://arxiv.org/abs/2610.27381>

---

## E. Agent mechanics for a rewrite-each-run knowledge base

### Recommendation

Five stages, most of them deterministic:

1. **Change detection (gate).** Store `last_run_commit` + a hash of the emitted pages. Unchanged tree and
   no new notes → exit with no writes. This alone is the cost control.
2. **Map (per unit).** One extraction call per MR/commit-range since `last_run_commit` — not per file,
   not per repo — returning `{claim, why, alternatives, governs[], evidence_url}`. Anything without an
   evidence URL is dropped in code, not in the prompt.
3. **Reduce.** Merge by *deterministic* key first (same governed path + decision verb), then
   embedding-similarity candidates, then one LLM call per cluster to merge/replace/keep. This is the
   consolidation pattern in the ACL 2026 long-term-memory work (HDBSCAN cluster → LLM decides
   MERGE/DELETE) <https://aclanthology.org/2026.findings-aacl.218.pdf> and Neo4j's four dry-runnable
   primitives (dedupe at 0.95 similarity, supersede detection, TTL archival — all default `dry_run=True`)
   <https://neo4j.com/labs/agent-memory/how-to/consolidation/>.
4. **Propose.** Branch + MR with the diff. Never push to the wiki default branch unreviewed: the diff is
   the verification surface and it caps blast radius when the agent is wrong.
5. **Verify.** Run `verify:` predicates, resolve every link, re-hash. A run that cannot verify its own
   output fails loudly instead of writing.

### Evidence

- **Incremental beats recompute, and deltas are tiny.** Sweep: ~1% cache miss per merged PR keyed on
  sha256, 1-2s to patch. Cursor: "most edits leave most chunks unchanged"; a 50k-file repo syncs 3.2 MB
  of hashes. Glean states the law: you want O(changes), you get O(fanout).
  <https://engineering.fb.com/2024/12/19/developer-tools/glean-open-source-code-indexing/>
- **Map-reduce needs guarded writes or it amplifies noise.** EntityBB (EMNLP 2026 Findings) orders its
  write path: fuzzy name canonicalisation → **exact-match dedupe → ≥85% similarity skip** → *then*
  model-driven rejection. Deterministic first, model second, because "repeated or stale writes can
  otherwise amplify cross-chunk conflicts during the final merge."
  <https://aclanthology.org/2026.findings-emnlp.384.pdf>
- **Bloat is an attention problem, not a storage problem.** Chroma tested 18 models: performance degrades
  with input length even on trivial tasks. On LongMemEval, focused ~300-token prompts beat ~113k-token
  full-history prompts across every model family; distractors hurt more as length grows, and *coherent*
  haystacks were worse than shuffled ones — plausible irrelevant context is actively harmful.
  <https://www.trychroma.com/research/context-rot> Hence "one line + link" entries and a hard page cap.
- **Bloat in practice:** ~300k tokens after ~5 memory-bank updates, and Cline's own position is that the
  bank "isn't about minimizing tokens" and is "overkill" for tasks under a day.
  <https://research.meetless.ai/methods/memory-bank>
- **Reviewable diffs beat elegant rewrites.** The measured memory bank's real cost was standalone "update
  memory bank" commits colliding with parallel worktrees; the fix was one live file capped at 80 lines
  instead of regenerating everything. <https://danhopwood.com/posts/the-memory-bank-framework>

### Counter-argument

- Per-MR calls are the expensive part: a repo with 500 MRs of history makes the first run a one-off batch
  you must bound (last N months or N MRs). After that it is incremental — but a new repo, or a rewritten
  page, silently becomes a full rebuild. Budget for it.
- Propose-then-MR conflicts with "runs periodically and just works". Either someone merges, or you
  auto-merge on green — and then you have given up the review gate that made stage 4 valuable.
- Bitemporal bookkeeping (`t_valid`, `t_invalid`, `superseded-by`) is the schema a small system abandons
  after six months. If you won't *render* superseded entries, don't store the fields.

---

## What I would NOT do

1. **No vector DB for code**, not first. Drift, storage and a security surface, for a benefit contested at
   our scale and best demonstrated by vendors selling it.
2. **No SCIP/Glean/Kythe as the storage format.** A protobuf or RocksDB index is not a wiki page, and
   Glean's own maintainer names the missing integrations as the adoption barrier.
3. **No full-repo dump as the durable artifact.** repomix is fine (29.3k stars) as a one-shot; as a
   per-project page it is stale on write and blows past context on anything large.
4. **No LLM DELETE of contradicted knowledge.** 18%/2% on changed facts; the leading vendor reportedly
   moved to ADD-only. Mark superseded, re-verify.
5. **No auto-generated architecture prose or diagrams as documentation.** DeepWiki is the controlled
   experiment: popular, useful for orientation, confidently wrong about a real maintainer's repo.
6. **No ADR-folder-only strategy.** ~1% of decisions live there; half the repos that try it stop at five.
7. **No hand-maintained progress/memory bank.** Duplicates `git log`, costs tokens every task, drifts
   exactly when you are busiest.
8. **No unbounded append-only base.** Context rot means the 400th entry makes the first 399 worse.
9. **No silent wiki writes from a scheduled job.** Branch + MR, or one bad run poisons every reader and
   nobody knows when it happened.

---

## Concrete shape I'd build

```
<project wiki>/
  Home.md                  # generated index: links, one-line summaries, last-run metadata
  knowledge/code-map.md    # tree, symbols w/ line numbers, import edges, entry points
  knowledge/decisions.md   # append+supersede, Nygard fields + governs/evidence/verify
  knowledge/known-issues.md# verify: command per entry, last_verified, auto-retire
  knowledge/ownership.md   # touched-by concentration + reviewers; suggestion only
  knowledge/_meta.md       # commit SHA, tool versions, page hashes, per-page token counts
```

Storage mechanics that bite (GitLab docs):

- A wiki is its **own git repository**, so per-project memory = per-project wiki. If you want *one* store
  for many projects, use a **group wiki** — relative links cannot cross repositories.
  <https://docs.gitlab.com/user/project/wiki/>
- Paths are **slugs**: spaces→hyphens, `/` makes subdirectories (`docs/my-page` → `/wikis/docs/my-page`),
  245-byte filename cap. Set the path explicitly instead of deriving it from the title; keep the human
  title in YAML front matter. <https://docs.gitlab.com/user/project/wiki/markdown/> ·
  <https://docs.gitlab.com/user/markdown/>
- **Wiki ↔ repo relative links are unsupported** (different repos); file links must be absolute.
  <https://stackoverflow.com/questions/42964762/referencing-repository-files-at-a-given-commit-in-gitlab-wiki>
- **Link policy:** facts point at immutable permalinks `/-/blob/<sha>/path#L12`, because the claim is
  about that moment and a branch link will silently mean something else later
  <https://docs.gitlab.com/18.8/user/project/repository/files/>; the *index* points at branch paths,
  because it should track current reality. Decide per link type or you get both kinds of rot.

Star counts, commit dates and benchmark figures were fetched 2026-11-20. The memory-framework benchmark
literature moves monthly and is contested by the vendors it ranks — re-check before quoting it.