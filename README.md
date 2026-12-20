# Growth Agent

Growth Agent is a deterministic simulator for organic campaigns on X. It ranks conversations, proposes posts, applies approval and scheduling rules, and measures simulated outcomes. The sample campaign promotes Oddpair, an anonymous chat app.

**Offline by default.** Only mock clients are included. No credentials, network requests, or running services are needed after installation. A published receipt means the mock accepted a post. The sample destination uses the reserved `oddpair.example` domain.

## Architecture

```mermaid
flowchart LR
    CLI[CLI or replay] --> V[Schema validation]
    V --> E[Cycle engine]
    E <-->|Search and measure| M[Mock clients]
    E --> P[Rank and draft]
    P --> Q[Approval and limits]
    Q <-->|Atomic reservation| DB[(SQLite)]
    Q -->|Due drafts only| M
    M -->|Receipt| E
    E --> R[JSON report]
    H[Historical snapshots] --> B[Backtest]
    B --> P
```

| File | Responsibility |
| --- | --- |
| [cli.mjs](cli.mjs) | Runs one cycle, replays a scenario or exports schemas. |
| [contracts.mjs](contracts.mjs) | Validates requests, signals, drafts, receipts and reports with Zod. |
| [planner.mjs](planner.mjs) | Filters posts, ranks candidates, picks a template and fingerprints the draft. |
| [engine.mjs](engine.mjs) | Coordinates approvals, scheduling, dispatch and result tracking. |
| [store.mjs](store.mjs) | Loads validated SQLite snapshots and commits queue changes atomically. |
| [clients.mjs](clients.mjs) | Implements search, publish and measure using fixtures. |
| [evaluation](evaluation/README.md) | Compares ranking rules on public historical data. The backtest never calls a publisher. |

## Run

From the repository root with Node.js 24 or later, run the following commands.

```sh
npm ci
npm run --silent demo
npm start --silent -- examples/preview.json examples/feed.json
npm run --silent schemas
npm test
```

The demo replays [launch.json](examples/launch.json) using a fresh in-memory database. Each step supplies a request and optionally replaces the entire feed. A feed is required for the first step. Edit a copy to simulate another launch. The returned JSON array contains one validated report per step. Changing an approved draft, its source or its time changes the digest. Preview the revised sequence through the proposal step first, then update the approval ID and synthetic receipt reference.

| UTC on Dec 17, 2026 | Expected outcome |
|---|---|
| 12:00 | Review three eligible conversations. The AI memory post scores 92. A highly engaged post about teens is filtered out. |
| 12:05 | Approve the exact draft. Wait for the scheduled time. |
| 12:15 | Record the first mock receipt. |
| 13:00 | Observe 120 clicks and 42 matched visitors. The cooldown prevents dispatch. |
| 19:00 | Use fresh signals and the conversion bonus to select another variant. |
| 19:15 | Record the second mock receipt with no manual intervention. |

## Run one cycle

Pass two files as in the preview command. This path preserves queue state in `.growth/mock.sqlite`, excluded from Git. Use replay for independent experiments. Each call is a single tick. No timer runs after exit. Set UTC time explicitly, with seconds and a trailing Z. Time cannot move backwards after a queue update.

| Mode | Behavior |
|---|---|
| preview | Compute the next decision without advancing the queue or publishing. |
| review | Queue a proposal. Copy its full `proposed.id` into the next request's `approve` array to authorize that exact draft. Leave the array empty to withhold approval. Switching to review puts a scheduled auto draft on hold. |
| auto | Schedule original posts automatically. Pending review drafts still require approval. |
| paused | Skip all client calls for this tick. Future ticks may resume. |

The CLI prints one JSON value to stdout. Failures return a stable error code with a nonzero exit status. A successful cycle can still report `uncertain`. Treat that as a stop signal. The schema command exports structural JSON Schemas. [contracts.mjs](contracts.mjs) also enforces cross-field checks such as unique IDs, ordered funnel counts and approval mode. Unknown fields and implicit type conversions are rejected.

## Decision rules

- Read up to 500 signals. Rank English originals under six hours old. Exclude flagged sensitive posts and a small keyword list. These filters are limited. No raw text is interpolated in drafts or saved in queue state. Replies are ideas for a human reviewer only.
- Eligibility still uses the original policy score of up to 30 points for phrase matches, 20 for freshness, 40 for weighted engagement per hour and 30 for matched visitors per click. The conversion estimate starts at 2 matches per 20 clicks and adds cumulative observed counts. This is a heuristic. It does not establish causation.
- Order candidates by continuous `priority`. When available, pass a `previous` object containing an earlier UTC `at` timestamp and integer `likes`, `replies`, and `reposts` totals. The adapter must supply prior observations. The agent does not fetch or infer them. See the [ranking formula](evaluation/README.md).
- Break ties by ascending signal ID. Keep one entry per author and the top ten overall. Require 35 points for an original post. Use the first unused template for its topic. Eight fixed variants are available. Suppress source and variant reuse for seven days, including expired proposals.
- Wait 15 minutes, expire after three hours, and allow at most two dispatch attempts in a rolling 24 hours with a six-hour gap. This intentionally favors low volume. Schedule times are earliest eligible times. A later tick is required to dispatch.
- SQLite serializes claims. A committed reservation precedes the publisher call. On a timeout, crash or bad receipt the reservation blocks all further sends. Never blindly replay an uncertain attempt. There is no automatic reconciliation in this mock version.
- Read cumulative metrics for seven days per post. Counts refer to unique visitors progressing through impressions, clicks, queue joins and successful matches. Repeated snapshots replace previous values. Regressive snapshots are ignored. Historical totals still inform future scores.

## Replacing the mocks

Inject a client bundle into `cycle(request, clients, store)`. The [client contract test](agent.test.mjs) exercises this boundary. To switch fixtures only, change the feed path. For adapter development, use another offline implementation of the same three functions.

| Function | Input | Return |
|---|---|---|
| search | discovery query, limit and UTC time | normalized signal array |
| publish | exact text and idempotency key | matching key and provider post ID |
| measure | post ID, UTM campaign and UTC time | cumulative funnel or null |

The mock adapter reads supplied snapshots. It makes no requests to X or Oddpair. Real execution deliberately requires adding a separate client kind to the contract and CLI, isolating live state, implementing authenticated adapters and privacy-preserving campaign attribution, and authorizing an account, spend limit and posting policy. Start with read-only shadow runs. Confirm platform rules, review actual drafts, implement receipt reconciliation and test an emergency stop before enabling writes. Never use mock approvals in a live environment.

## Historical evaluation

Open [the interactive benchmark report](evaluation/report.html) locally after cloning · [Data sources, interpretation and instructions](evaluation/README.md). Run `npm test` for the agent and evaluator tests. With the local historical inputs present, run `npm run benchmarks` to verify all 42 comparisons.
