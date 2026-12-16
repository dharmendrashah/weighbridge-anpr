# 18. Scan-match reconciliation and the owner view

**Status: DRAFT for owner approval (2026-12-16). Not built.** Reviewed by eight
read-only reviewers (design, zoom-out, structure, readiness, code facts, ideas,
style, plain-reading); their findings are folded in (§17). Releases here are
proposals; [15](15-execution-plan.md) wins on any conflict once they are added
there. New questions are **Q28 to Q38** (§16) and move to
[11](11-open-questions.md) on approval.

## 0. What the owner is asked to approve

| #   | Ask                                                                                                  | Default if you do not answer                    |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| A   | Build **stage 0** only first: record every kiosk callback, including refused ones. Nothing else yet. | Yes. It changes no barrier, no answer.          |
| B   | Decide, after the numbers, what a **different plate** should do: just count, warn, or block (§6).    | Count and warn. Never block until you decide.   |
| C   | Allow a second, optional service on each Jetson that stores visits and shows a page (D10 to D12).    | Not built until stage 0 shows it is worth it.   |
| D   | Say who may see plates and weights on the page, and from where (Q33).                                | Only on the Jetson itself, read only, no login. |
| E   | Give us the backend call that returns the scanned vehicle for a `backendId` (Q28).                   | Stage 2 and 3 stay blocked.                     |

**One thing to know before you sign.** A page with no login shows plates and
weights to anyone who can reach it, and, if it can write notes, lets that person
clear the "needs a look" list. We therefore make it **read only and local by
default**, and send the owner a **daily WhatsApp summary** instead (D12).

## 1. The goal and the real risk

After every weighment, answer one question: **is the vehicle the kiosk weighed the
same vehicle the camera saw?** Then show the owner how often that is true and list
the visits that need a human look.

Risks in order of cost:

1. **Truck stuck on the bridge.** Today a callback for a different plate is
   refused with `409`, the kiosk does not retry, and the truck waits for a timeout
   and an operator. This is a daily operations cost. It is stage 0's first target.
2. **Wrong ticket or fraud.** A driver scans another truck's pass, or one pass is
   reused. Money is billed to the wrong vehicle. This is what the reconciliation
   detects, after the fact.
3. **Camera misreads.** A nuisance, not a money risk.

## 2. Words used here

| Term       | Meaning                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Soft pass  | The kiosk weighs the vehicle whose code the driver scans, and ignores the plate the controller pushed (Q29 to confirm).      |
| Cycle      | One run of the controller for one truck: admit, position, push to kiosk, weigh, release. See [03](03-cycle-flow.md).         |
| Visit      | The record of one truck's cycle plus everything that happened to it later (callback, backend answer, verdict).               |
| Late pass  | A callback that arrives after the cycle aborted, accepted for an exit-only cycle. See [03 §7](03-cycle-flow.md).             |
| Event file | An append-only file of JSON lines the controller writes (formerly "ledger" in drafts). One line per event.                   |
| Checker    | The optional second service in the same image that reads the event file, asks the backend, and builds verdicts and the page. |
| Verdict    | The result for a visit: match, mismatch, and so on (§9). Computed from facts, never typed in.                                |
| Admitted   | The controller accepted the truck and started a cycle (`kind: full`). Exit-only cycles are **not** admitted visits.          |
| Weighed    | A `pass` callback was accepted or recorded for the visit.                                                                    |

## 3. What is known, and from where

| #   | Fact                                                                                                                                                                                                                                                                                                   | Source                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | The controller pushes `{vehicleNo, cycleId}` to the kiosk after the truck is positioned.                                                                                                                                                                                                               | `cycle-workflow.ts`, `http-kiosk-client.ts`                                                                                                                       |
| F2  | The kiosk weighs whichever code the driver scans and ignores our plate.                                                                                                                                                                                                                                | Product owner, 2026-12-16. **Conflicts with [05](05-api-contracts.md) and [11](11-open-questions.md) Q2** ("kiosk always accepts our number"). Unproven. See Q29. |
| F3  | After weighing the kiosk posts `vehicleNo`, `weight`, `backendId` to `/vehicle-pass`.                                                                                                                                                                                                                  | [05 §3](05-api-contracts.md), `schemas.ts`                                                                                                                        |
| F4  | A backend call returns the scanned vehicle for a `backendId`. Not yet supplied.                                                                                                                                                                                                                        | Product owner (Q28)                                                                                                                                               |
| F5  | Weight and `backendId` are logged only on `weighment_reported` and `late_pass_accepted`. Nothing is stored; `Metrics` keeps 200 records in memory and resets on restart.                                                                                                                               | `cycle-coordinator.ts`, `metrics.ts`                                                                                                                              |
| F6  | A callback is accepted only if: the cycle is `full` and the push has started, the slot is not already resolved, and **either** `cycleId` matches (then `vehicleNo` is ignored) **or** the plate keys match (a number-less `failed` matches any active cycle). Otherwise a late-pass check, else `409`. | `cycle-coordinator.ts` 552 to 602                                                                                                                                 |
| F7  | A `400` (bad body, including `weight: null`, `backendId: null`, or a pass with no `vehicleNo`) and a `403` never reach the coordinator. A `409` carries no reason and no body in the log.                                                                                                              | `public-server.ts`                                                                                                                                                |
| F8  | `weight` and `backendId` may be string, number or boolean. Zod drops unknown keys inside `data`; large numbers lose digits after `JSON.parse`.                                                                                                                                                         | `schemas.ts`, `json-app.ts`                                                                                                                                       |
| F9  | A plate that normalises to empty is refused `400` at admission, so no cycle exists for it.                                                                                                                                                                                                             | `public-server.ts`, `vehicle-number.ts`                                                                                                                           |
| F10 | `isPlaceholder` is not stored; it is `placeholderKeys.includes(key)` and the config value is not normalised (a `"0000"` entry never matches key `"0"`).                                                                                                                                                | `cycle-coordinator.ts`, `service.ts`                                                                                                                              |

**Numbers from wb1, 72 h to 2026-12-16 (counted from `docker logs`).** 41
`/vehicle-pass` answered `200`, 12 answered `409`; 33 `weighment_reported`. Of the
12 refusals, 8 came right after a completed cycle and 4 are unexplained.

**Assumed, not proven:** the 8 are duplicate sends. Why would the kiosk send twice
after a `200`? Unknown.

**What the 33 do not prove.** In all 33 the kiosk's `vehicleNo` equalled our plate.
That is true **by construction**: F6 only accepts a callback whose plate equals
ours (or whose `cycleId` matches). So it says nothing about what the kiosk really
reports. The 12 refusals are where any different plate would be, and their bodies
were never logged. **We have measured nothing yet.** That is why stage 0 exists.

## 4. Decisions

Status: **Proposed** until the owner approves. Numbering continues from
[01 §5](01-overview-and-scope.md) and [14 §8](14-real-world-scenarios.md).

| #   | Decision                                                                                                                                | Changes                                                       | Status   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| D10 | A durable record of visits: an event file written by the controller, plus an optional checker database. Cycle state stays in memory.    | Reverses D4 and 01 non-goal "persistence, history, dashboard" | Proposed |
| D11 | Reconciliation lives **outside** the hardware path. The controller only appends events.                                                 | Reverses D7 (hardware only), in part                          | Proposed |
| D12 | A small page, read only and on `127.0.0.1` by default. Notes need a PIN and are off by default. The owner gets a daily WhatsApp digest. | Partly reverses D8 and 01 non-goal "network UI"               | Proposed |
| D13 | One `config.json`. A new optional `ledger` block. Same strict schema, same image-first order as [06](06-configuration.md).              | Replaces the draft's second config file                       | Proposed |
| D14 | One image, a second entry point (`node dist/checker.js`), behind a compose **profile**, off by default.                                 | New, see §8                                                   | Proposed |
| D15 | Stage 0 changes **no** answer and **no** barrier timing.                                                                                | New                                                           | Proposed |

Kept: D5 (the kiosk does not change). Doc updates on approval: 01 §4 and §5, 04 §2
and §8 ("no database"), 05 (§5 note and the stale `vehicle_pass_unmatched`
references in 03), 06, 08 (heading "one image, one container"), 11, README.

## 5. Stages, with a go or stop gate between each

| Stage | Release (proposed) | Deliverable                                                                                                                                                                                         | Gate to continue                                                                                                                |
| ----- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 0     | 0.8.0              | **Record every callback** (log only): raw body, HTTP status, the **reason** for a refusal, active cycle id and state. Plus one deliberate wrong-scan test on wb2 and a photo of the printed ticket. | Run 7 days. Classify every `409`: duplicate, different plate, no cycle, late. If different plates are near zero, **stop here**. |
| 1     | 0.8.1              | Event file writer (§7), off by default. A `boot` event, every cycle event, every callback.                                                                                                          | wb2, one day: lines match the log; cycle phase p50 and p95 within ±10% of the last 200 cycles; failing-disk tests pass.         |
| 2     | 0.9.0              | Checker: ingest, backend client behind a **fake**, verdicts, a daily WhatsApp digest and CSV. No page.                                                                                              | All reconcile, ingest and client rows of §12 pass in CI. Needs only the port, not the real API.                                 |
| 3     | 0.9.1              | Real backend client, shadow mode on wb2.                                                                                                                                                            | At least 50 weighed visits or the whole week; every mismatch explained; backend success 95% or more; coverage 90% or more.      |
| 4     | 0.10.0             | The page (§11).                                                                                                                                                                                     | Owner hand-counts ten visits (random, at least one of each verdict) and agrees on match, coverage and not-weighed.              |
| 5     | later              | wb1 rollout, then decision B with the numbers.                                                                                                                                                      | Owner decision recorded in [11](11-open-questions.md).                                                                          |

**Why this order.** The zoom-out review's point stands: the controller is the least
natural place for a billing-integrity report, and the backend or the kiosk may be
better (Q38). Stage 0 costs a few log lines and tells us whether any of the rest is
worth building.

## 6. The behaviour question (decision B)

Today (F6): a different plate gets `409`, the kiosk gives up, the truck waits for a
timeout and an operator.

- **Step A, now:** observe only. No change to when a barrier opens.
- **Step B, later, with data:** (a) keep refusing; (b) accept a callback for the
  active cycle even when the plate differs, release the truck, and flag `MISMATCH`.
  Guard (b) with "`backendId` not seen before". (b) is faster for the driver and moves
  the check to after the fact. It is a **safety and money** decision for the owner and
  is not in this plan.

## 7. The event file

### 7.1 Line format `v:1`

One JSON object per line, UTF-8, ends with `\n`, at most 8 KiB (a longer body is
truncated and `"trunc":true`). Common fields: `v`, `seq` (per file), `boot` (random
id per process start), `ts` (ISO 8601 UTC, wall clock), `mono` (monotonic ms), `ev`,
`wb` (weighbridge id).

| `ev`         | Fields                                                                                                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boot`       | `version`. Lets the checker see a restart (a cycle with no end becomes `NOT_WEIGHED (restart)`).                                                                                                                                                                                         |
| `arrival`    | `cycleId`, `side`, `plate` (display), `key`, `placeholder`, `kind` (`full` or `exit_only`), `lateOf?` (the aborted cycle's id)                                                                                                                                                           |
| `positioned` | `cycleId`                                                                                                                                                                                                                                                                                |
| `pushed`     | `cycleId`, `attempt`                                                                                                                                                                                                                                                                     |
| `cycle_end`  | `cycleId`, `outcome`, `reason`, `forced`, `totalMs`, `phases`                                                                                                                                                                                                                            |
| `kiosk_cb`   | `cbId` (`boot:seq`), `cycleId` or null, `httpStatus`, `answer` (`matched`, `late_pass`, `unmatched`, `shutting_down`, `invalid`, `forbidden`), `why` (refusal reason, §7.4), `kind` (`pass` or `failed` or null), `body` (the raw text exactly as received, plus the parsed form), `key` |
| `operator`   | `cycleId`, `action` (`reset`, `force`, `skip`, `call_next`, `hold`)                                                                                                                                                                                                                      |

Reader rules: skip an unknown `v` or `ev` and count it; never crash. A new
optional field is not a version bump. A rename or removal is `v:2`. `cycleId` may be
null (an orphan callback has no cycle).

### 7.2 The writer

- A new application port `ports/visit-ledger.ts`: `record(event): void`. Synchronous,
  never throws, never awaits. The default is a no-op. It is **not** added to
  `CycleObserver`, which stays "a narrow view of Metrics".
- `infrastructure/ledger/jsonl-ledger-writer.ts`: a bounded queue (1000, drop oldest,
  a `ledger_dropped` counter) and one writer loop. One `datasync` per batch, never in
  the request path. On open, if the last byte is not `\n`, write one; recover `seq`
  from the last complete line.
- Rotation by **rename**, daily or at 64 MiB, never copy-truncate. The controller
  never deletes. Retention (default 400 days) is applied by the checker only after
  it has read the file.
- On `ENOSPC`, `EACCES` or `EIO`: one warning per 60 s, retry open every 30 s, keep
  dropping, expose `ledger: {ok, queued, dropped, lastErrorAt}` on `/status`. The
  [watchman](16-watchman.md) raises a problem after 3 minutes of `ok:false`
  (wording to be added to doc 16 §5 and tested by its banned-word rule).
- **Where each event is emitted:** `arrival`, `positioned`, `pushed`, `cycle_end` and
  `operator` from the coordinator and `OperatorService`. **`kiosk_cb` from the
  `/vehicle-pass` route**, because only the route sees `400`, `403` and the raw body.
  `reportWeighment` must return a **reason**, not just `'unmatched'` (a small change
  to the safety path, so it gets its own tests).
- The controller does not know `weighbridgeId`, the plate key or `isPlaceholder`;
  `service.ts` supplies them. Placeholder uses the **configured** `placeholderKeys`,
  not a hard-coded `0`. Fix the unnormalised-config quirk (F10) in the same change.

### 7.3 Identity and duplicates

- **Visit key** = the `cycleId` of the `full` cycle. A late-pass `exit_only` cycle
  writes `arrival{kind:'exit_only', lateOf:<original>}` and attaches to the original
  visit. Exit-only cycles are not "admitted".
- **Ingest key** = (file id, `seq`). Replaying a line is `INSERT OR IGNORE`.
- **Duplicate callback** = the same non-null `backendId` with `kind: pass` again in
  the **same visit**. The same `backendId` in a **different visit within 24 h** is a
  flag (`backend_id_reuse`), not a duplicate: a pass may legitimately cover two
  weighments (Q30). A missing `backendId` has no duplicate key.
- If a second pass differs in weight after parsing, set `conflicting_duplicate`. The
  first in `seq` order wins the visit.

### 7.4 Refusal reasons (`why`)

`no_active_cycle`, `plate_differs`, `push_not_started`, `already_resolved`,
`exit_only_cycle`, `late_window_expired`, `late_sensors_refused`, `bad_body`,
`forbidden_source`, `shutting_down`. This is what turns "12 unexplained 409s" into
a count per cause.

## 8. Architecture, deploy and rollback

```
kiosk  --/vehicle-pass-->  controller  --append-->  data/ledger/*.jsonl
ANPR   --/vehicles------->     |                        |  read
                               v                        v
                      barriers, signs, audio     checker (same image, profile "ledger")
                                                   |- ingest -> SQLite (checker.db)
                                                   |- backend client (queue, retry)
                                                   |- reconcile (pure function)
                                                   '- digest, CSV, page
```

Diagram: no draw.io page yet; add one on approval.

Why not the other options: **A** (everything in the controller) shares a process with
the barriers. **C** (controller calls the checker) needs an outbox in the controller
anyway, which is the event file. **D** (ANPR sends the expected `backendId` and the
controller compares IDs, with no backend call) is **cheaper if ANPR can do it** and is
Q37. Ask before building the checker.

Fit with the repo (structure review):

1. **One image.** The checker is `node dist/checker.js` in the same image, in the same
   compose project, `image: ${WB_IMAGE}:${WB_VERSION}`. Versions, release, prune and
   rollback stay as they are. `node:sqlite` is experimental in Node 24; pin the Node
   version and add a start-up smoke test to the image CI.
2. **Off by default.** The service has `profiles: ["ledger"]`. `.env` carries
   `WB_LEDGER=0|1`, mapped to `COMPOSE_PROFILES` in the CLI's `compose()` helper, with
   `env_set` back-filling missing keys on update (as `cmd_up` does for `WB_HTTP_PORT`).
   An auto-update therefore **cannot** start the checker on its own. Enable per host
   after the image is deployed.
3. **Data volume.** `./data:/app/data` read-write, owned by uid 1000, created by
   `install_files`. `uninstall --purge` asks about data separately.
4. **Config.** An optional `ledger` block in the one `config.json`: `enabled`,
   `path`, `maxBytes`, `backend` (`url`, credential reference, timeouts), `page`
   (`bind`, `port`, `allowFrom`, `writeEnabled`), `retentionDays`, `weightMaxKg`,
   `timezone`. Strict schema, defaults, unknown keys rejected. `checkconfig.js` covers
   it. The credential is read from the config, never from the repo or the event file.
5. **Rollback.** First `wb-controller ledger off` (removes the key and sets
   `WB_LEDGER=0`), **then** `wb-controller rollback`. `cmd_switch` refuses a target
   below `WB_LEDGER_MIN` while the key is present. The installer CI test gets: fresh
   install with the ledger off; update that leaves it off; enable; update with it on;
   rollback with the key present (refused); kill the checker and see Docker restart it.
6. **Health.** The checker has its own compose healthcheck. `wait_healthy` still
   gates rollback on the controller **only**. A checker fault never triggers a
   controller rollback, and the controller has no `depends_on` on it. `wb-controller
status` gets a non-gating `ledger` line; `logs ledger` is supported.
7. **Layering.** A new `src/ledger-contract/` (zod schema of the line, imports
   nothing) shared by writer and checker. A new `src/checker/**` layer in
   `eslint.config.js`: it may import `domain/vehicle-number`, `ledger-contract` and
   libraries, nothing in `infrastructure/adam|led|audio|kiosk|http` or `service.js`.
   The controller may not import `checker/**`. Update [04 §2](04-architecture.md).
8. **Assets.** The checker folds into the existing `docker-compose.yml`, so no new
   release asset is needed (the lists in `package-release.sh`, `install.sh` and
   `release.yml` stay the same).
9. **Rebuild.** SQLite is a projection of three append-only files: the event file,
   `review.jsonl` (notes) and `backend.jsonl` (every backend answer with its time).
   Wiping the database and replaying them loses nothing.

## 9. Verdicts and KPIs

Two separate things, because a callback fact is not a visit result.

**Callback status** (per callback): accepted, refused (with `why`), duplicate,
orphan, late pass.

**Plate comparison** (per visit):

| Verdict        | Meaning                                                                                                                                                                                                                                 | In the ratio? |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `MATCH`        | ANPR key equals the backend vehicle's key                                                                                                                                                                                               | yes           |
| `MISMATCH`     | Both known and different (wrong pass, swap, trailer, or a misread; see Q30)                                                                                                                                                             | yes           |
| `NO_PLATE`     | ANPR sent a placeholder. Still shows the backend plate it could have matched                                                                                                                                                            | no            |
| `UNVERIFIED`   | No `backendId`, empty vehicle number, not found, error or retries used up, with the reason                                                                                                                                              | no            |
| `PENDING`      | Backend not yet answered                                                                                                                                                                                                                | no            |
| `WEIGH_FAILED` | Kiosk said `vehicle failed`                                                                                                                                                                                                             | no            |
| `NOT_WEIGHED`  | Cycle ended with no accepted pass. Reason shown (timeout, left, operator, restart). **A refused callback with a `backendId` is still reconciled** and shown as "refused, but compared", so refused visits are not hidden from the ratio | no            |

**Look-alike is a flag, not a match.** `lookalike` is set when the keys differ but
are equal after folding `O,Q,D→0`, `I,L→1`, `B→8`, `S→5`, `Z→2` (table in
`src/domain/lookalike.ts`), applied **after** `normaliseVehicleKey`, over the whole
string, no stripping. It sends the visit to "needs a look" and is **never counted as
`MATCH`**. Known limit: it is not position-aware, so it can flag two genuinely
different plates; the page shows both plates with the differing characters marked.
Test vectors: `MH12AB1234` vs `MH12A81234` → lookalike; `KA01AB1` vs `KA0IAB1` →
lookalike; placeholders are handled before folding.

**Precedence, first hit wins:**

1. callback with no cycle → orphan (a callback row, not a visit)
2. operator action and no pass → `NOT_WEIGHED` + flag `operator_action`
3. cycle ended with no accepted pass → `WEIGH_FAILED` or `NOT_WEIGHED`
4. ANPR placeholder → `NO_PLATE`
5. no `backendId`, empty vehicle number, or retries used up → `UNVERIFIED`
6. lookups not final → `PENDING`
7. equal keys → `MATCH`; else `MISMATCH` (+ `lookalike` flag if folded keys equal)

Flags: `weight_outlier`, `conflicting_duplicate`, `multi_backend_id`,
`backend_id_reuse`, `operator_action`, `lookalike`, `timing` (callback before
`positioned`, or under N seconds after it), `plate_changed` (a second plate pushed in
the same cycle). The verdict is a **pure function** of its inputs; a re-check
replaces it and keeps the history.

**Headline.** "Exact match: x of n compared." Always show the raw counts. Below 20
compared, show "too few visits" and no percentage (at about 11 trucks a day, one
mismatch moves the ratio by about 9 points). **Coverage** = compared ÷ all weighed
visits including refused-but-compared ones; a high ratio with low coverage is shown
as a warning, never as good news. At a denominator of 0, show "n/a".
The label says "plate agreement, camera vs backend", not "driver compliance".

KPIs, only those tied to the question: match, mismatch, lookalike count, no-plate,
unverified (by reason), not-weighed, failed-weigh, duplicate and orphan callbacks,
`backend_id_reuse`, backend health (success rate, median latency, queue depth),
unreviewed more than 24 h. Trends, per-hour views, p95 and the weight-outlier limit
wait until there is data.

## 10. The backend client

A port that does not wait for Q28:

```ts
type BackendLookup =
  | { kind: 'ok'; vehicleNo: string | null; raw: unknown }
  | { kind: 'not_found' }
  | { kind: 'auth' }
  | { kind: 'rate_limited'; retryAfterMs: number | null }
  | { kind: 'transient'; error: string }
  | { kind: 'bad_shape'; rawTruncated: string };
interface BackendClient {
  lookup(backendId: string, signal: AbortSignal): Promise<BackendLookup>;
}
```

Defaults (to confirm): timeout 5 s, one at a time, 1 s apart (or `Retry-After`).
`transient`: backoff 5 s, 15 s, 45 s, 2 min, 5 min, 8 tries over an hour, then
`UNVERIFIED(error)`. `not_found`: 3 tries 30 s apart (the record may be late), then
`UNVERIFIED(not_found)`. `auth`: stop, show "backend credential" on the health tile,
retry after 10 min or by hand. Queue cap 5000, oldest first. A re-check adds a new
row; the latest `ok` wins and earlier answers stay visible.

Safety of the input: `backendId` comes from an unauthenticated callback. Convert with
`String(x).trim()`; reject empty, boolean or over-100-character values
("nothing to fetch"); allow only a safe character set and URL-encode it. Lookups per
hour are capped. `vehiclePassAllowFrom` must be set for this feature. Verdicts can
change after a re-check, and the page says so.

## 11. The page and the digest

- **Default:** bound to `127.0.0.1`, read only. A LAN bind needs `allowFrom`. Notes
  need `writeEnabled`, a PIN, a typed name, an Origin check and a rate limit.
  Acknowledging never changes or hides a verdict; notes are append-only with history.
- **Pages:** Today, Visits (day, side, verdict, plate), one Visit (a timeline: arrival,
  positioned, pushed, each callback with its refusal reason, each backend answer, the
  verdict), Needs a look. Trends later.
- **Top line:** one traffic light. "All compared trucks match", "3 need a look", or
  "Not checking: backend down since 01:10" (grey, never green), with "last truck
  weighed 4 min ago" and "data as of hh:mm".
- **Words:** plain, as in [16 §5](16-watchman.md), with its banned-word test applied
  to labels. "Scan does not match camera", never "fraud". The page says "evidence,
  not proof".
- **Routes:** `GET /api/today`, `/api/visits?day&side&verdict&plate&page` (50 per
  page), `/api/visits/:id`, `POST /api/visits/:id/review` (note up to 1000 chars),
  `GET /export.csv?day`. Server-rendered HTML, no build step. CSV prefixes `'` to any
  field starting with `=`, `+`, `-` or `@`.
- **Time:** site-local `timezone` in config; the day ends at local midnight.
- **Daily WhatsApp digest** through the existing gateway ([16 §8](16-watchman.md)):
  counts, each mismatch with both plates and the weight, unverified count, "checker
  was down from X to Y". This is what the owner reads.
- **Later, cheap, only if there is data:** the ANPR plate image beside both plates
  (needs the camera to expose it, Q36); "usual pair" history; weight against that
  plate's own range after about two weeks. Deferred: a risk score, learned aliases,
  auto-release.

## 12. Scenarios

Prefix `RC-` so they do not clash with D, B and S numbers in other docs. Type: P
positive, N negative, E edge. Layer: **R** reconcile, **I** ingest, **B** backend
client, **H** controller HTTP, **L** controller ledger, **W** web, **Site** not CI.
Each row becomes a table-driven fixture in `test/ledger/`, `test/checker/` and
`test/fixtures/ledger/*.jsonl`, with an exact assertion (verdict, flags, HTTP status,
row count).

### Driver

| ID    | Type | Scenario                                          | Expected                                                                               | Layer | Stage |
| ----- | ---- | ------------------------------------------------- | -------------------------------------------------------------------------------------- | ----- | ----- |
| RC-D1 | P    | Drives on, scans own pass, weighed                | `MATCH`                                                                                | R     | 2     |
| RC-D2 | N    | Scans another truck's pass                        | `MISMATCH`, needs a look; callback accepted or refused-but-compared                    | R, H  | 0, 2  |
| RC-D3 | E    | Double tap, same `backendId` twice in one visit   | one visit, second is a duplicate, first wins                                           | I     | 2     |
| RC-D4 | E    | Scans, then drives off before the kiosk answers   | abort; a late callback within the window is `late_pass` on the same visit, else orphan | H, I  | 0, 2  |
| RC-D5 | E    | No pass, kiosk fails                              | `WEIGH_FAILED`                                                                         | R     | 2     |
| RC-D6 | E    | Pass is for a trailer or a company's other truck  | `MISMATCH`; owner decides; note                                                        | R     | 2     |
| RC-D7 | E    | Two trucks drive on together                      | two `backendId`s in one cycle set `multi_backend_id`                                   | R     | 2     |
| RC-D8 | E    | Same pass used again in another visit within 24 h | flag `backend_id_reuse`, not a duplicate                                               | R     | 2     |

### Vehicle and camera

| ID    | Type | Scenario                            | Expected                                                         | Layer | Stage |
| ----- | ---- | ----------------------------------- | ---------------------------------------------------------------- | ----- | ----- |
| RC-V1 | P    | Plate read right                    | `MATCH`                                                          | R     | 2     |
| RC-V2 | E    | Camera reads `8` for `B`            | `MISMATCH` + `lookalike`, needs a look                           | R     | 2     |
| RC-V3 | N    | Camera reads a different real plate | `MISMATCH`                                                       | R     | 2     |
| RC-V4 | E    | Camera sends the placeholder        | `NO_PLATE`, backend plate still shown                            | R     | 2     |
| RC-V5 | E    | Spaces, dashes, case                | equal after `normaliseVehicleKey`                                | R     | 2     |
| RC-V6 | E    | Kiosk `vehicleNo` is a JSON number  | parsed as today; one shared function                             | H     | 0     |
| RC-V7 | E    | Plate normalises to empty           | `400` at admission, no visit (F9). The refused request is logged | H     | 0     |
| RC-V8 | E    | Second plate pushed in one cycle    | flag `plate_changed`                                             | R     | 2     |

### Kiosk

| ID     | Type | Scenario                             | Expected                                                              | Layer | Stage |
| ------ | ---- | ------------------------------------ | --------------------------------------------------------------------- | ----- | ----- |
| RC-K1  | P    | Callback with all three fields       | recorded with raw body                                                | L, H  | 0, 1  |
| RC-K2  | E    | No `backendId`                       | `UNVERIFIED(no_backend_id)`                                           | R     | 2     |
| RC-K3  | E    | `weight` or `backendId` is `null`    | `400` today (F7); body logged; decision in Q32                        | H     | 0     |
| RC-K4  | E    | Pass with no `vehicleNo`             | `400` today (F7); body logged. If the soft-pass kiosk sends none, Q32 | H     | 0     |
| RC-K5  | E    | Weight as text, number or with units | parsed leniently, raw kept                                            | I     | 2     |
| RC-K6  | E    | Second callback, different weight    | both kept; first wins; `conflicting_duplicate`                        | I     | 2     |
| RC-K7  | E    | Callback after cycle ended           | `late_pass` if in the window and the reason allows, else orphan       | H     | 0     |
| RC-K8  | E    | Callback plate differs from ours     | stage 0/1: refused as today, `why: plate_differs`, body kept          | H     | 0     |
| RC-K9  | E    | Kiosk sends `cycleId` back           | matched by `cycleId` first (as today); `vehicleNo` ignored            | H     | 0     |
| RC-K10 | E    | Callback arrives before `positioned` | refused `push_not_started`; flag `timing`                             | H, R  | 0, 2  |
| RC-K11 | N    | Kiosk down or slow                   | existing retries; `NOT_WEIGHED` if no pass                            | R     | 2     |

### Operator

| ID    | Type | Scenario                                   | Expected                                                              | Layer | Stage |
| ----- | ---- | ------------------------------------------ | --------------------------------------------------------------------- | ----- | ----- |
| RC-O1 | P    | Opens the page on the Jetson               | Today page, no login                                                  | W     | 4     |
| RC-O2 | P    | Sees a mismatch, acknowledges with a note  | leaves "needs a look"; verdict unchanged; note stored                 | W     | 4     |
| RC-O3 | E    | Forced a cycle or opened a barrier by hand | flag `operator_action`; a barrier opened outside a cycle has no visit | R     | 2     |
| RC-O4 | E    | Resets a stuck cycle                       | `NOT_WEIGHED(operator)`                                               | R     | 2     |
| RC-O5 | P    | Wants a day's report                       | CSV; formula-guarded                                                  | W     | 4     |
| RC-O6 | E    | Wrong acknowledgement                      | notes append-only, history shown                                      | W     | 4     |

### Backend

| ID     | Type | Scenario                                       | Expected                                                                                 | Layer | Stage |
| ------ | ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- | ----- | ----- |
| RC-B1  | P    | Fast answer                                    | verdict in seconds                                                                       | B     | 2     |
| RC-B2  | E    | Slow, over timeout                             | backoff, `PENDING`                                                                       | B     | 2     |
| RC-B3  | N    | Down for hours                                 | queue to cap, drains oldest first, coverage drops visibly                                | B     | 2     |
| RC-B4  | N    | `404`                                          | 3 tries then `UNVERIFIED(not_found)`                                                     | B     | 2     |
| RC-B5  | N    | `401` or `403`                                 | stop, "backend credential" on health                                                     | B     | 2     |
| RC-B6  | E    | Record has no vehicle number                   | `UNVERIFIED(empty)`                                                                      | B, R  | 2     |
| RC-B7  | E    | Response shape changes                         | `bad_shape`, raw kept, health red, no verdict                                            | B     | 2     |
| RC-B8  | E    | Record edited later                            | re-check adds a row; both shown                                                          | B, R  | 2     |
| RC-B9  | E    | Rate limit                                     | honour `Retry-After`                                                                     | B     | 2     |
| RC-B10 | E    | Hostile `backendId` (`../x`, 10 kB)            | rejected before any URL is built                                                         | B     | 2     |
| RC-B11 | E    | Site has no internet (wb1 showed DNS failures) | `PENDING` and the "Not checking" banner. Coverage expectation stated in the stage 3 gate | B, W  | 2, 4  |

### Controller, disk and network

| ID     | Type | Scenario                                   | Expected                                                                          | Layer | Stage |
| ------ | ---- | ------------------------------------------ | --------------------------------------------------------------------------------- | ----- | ----- |
| RC-C1  | E    | Controller restarts mid-cycle              | `boot` event; the open cycle becomes `NOT_WEIGHED(restart)`                       | I     | 1, 2  |
| RC-C2  | N    | Event file unwritable, full, or fsync slow | cycle, barriers and HTTP answers unchanged; `ledger_failed`; watchman after 3 min | L     | 1     |
| RC-C3  | E    | Checker down for a day                     | file keeps growing; catches up with no duplicates                                 | I     | 2     |
| RC-C4  | E    | Half-written last line                     | skipped until complete; on writer open a `\n` is added                            | I, L  | 1, 2  |
| RC-C5  | E    | Clock jumps                                | order by `(file, seq)`, time shown as recorded                                    | I     | 2     |
| RC-C6  | E    | File rotated while the checker reads       | inode change detected, old file drained first                                     | I     | 2     |
| RC-C7  | E    | Disk fills with history                    | retention by the checker; size line in `status`                                   | I     | 2     |
| RC-C8  | E    | A hanging or throwing sink                 | no phase moves (fake clock)                                                       | L     | 1     |
| RC-C9  | E    | Old image, new `ledger` key                | crash-loop by design; the rollback order in §8 prevents it                        | Site  | 1     |
| RC-C10 | E    | Someone reaches the page who should not    | bind and `allowFrom`; accepted risk recorded in Q33                               | Site  | 4     |
| RC-C11 | E    | wb1 and wb2 on one LAN                     | each has its own page and database; no cross-site view in v1 (Q35)                | Site  | 4     |
| RC-C12 | E    | Auto-update runs while the checker is off  | nothing starts (profile)                                                          | Site  | 1     |

## 13. Test doubles needed

`FakeLedgerSink` (records; throw, hang, slow modes). A temp-directory helper with
injectable `ENOSPC`, `EACCES`, partial line, rename rotation and inode change.
`FakeBackend` scripted per call, with latency on the fake clock. A `wallMs()` on the
clock port and `fake-clock.ts` (today `Clock` has only monotonic time and sleep), with
a jump for RC-C5. An in-memory SQLite factory with migrations applied. A fixture
builder `ledger().arrival(...).cb(...)` that emits JSONL. CI for the checker needs
Node 24 for `node:sqlite`; the controller's tests keep their Node.

SQLite: `PRAGMA journal_mode=WAL; foreign_keys=ON; user_version=N`, forward-only
migrations in one transaction, refuse to start if `user_version` is newer than the
image. Tables: `event(file_id, seq, ts, ev, visit_id, raw)`, `visit`, `callback`,
`backend_lookup`, `review_note`, `ingest_state(file_id, inode, offset, last_seq)`.
The `ingest_state` update and the event inserts commit in **one** transaction.

## 14. Releases and rollback

Order for every release: **deploy the image first, then add config keys.** Rollback:
remove the keys first (`wb-controller ledger off`), then revert the image. Stage 0
adds no config key and needs no ordering. The checker never ships through
auto-update; the owner enables it per host after the image is on (§8 item 2). After
sign-off, wb2 first, then wb1.

## 15. What this plan does not do

It does not change when a barrier opens (until decision B). It does not block a
truck. It does not contact the backend from the controller. It does not give a
cross-site view. It does not store images.

## 16. Open questions

| #   | Question                                                                                                                                                                                       | Current assumption                                                        | What breaks if wrong                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| Q28 | The backend call for a `backendId`: URL, auth, a sample response, the field that holds the vehicle number, latency, rate limit, and whether the record exists the moment the kiosk calls back. | Unknown                                                                   | Stages 2 and 3 cannot start                           |
| Q29 | Does the kiosk really ignore our plate? What does the printed ticket show on a deliberate wrong scan? Is ANPR's plate raw OCR or backend-validated ([01 §4](01-overview-and-scope.md))?        | Kiosk ignores it (owner, today); [05](05-api-contracts.md) says otherwise | A "mismatch" may mean a camera slip, not a wrong pass |
| Q30 | One pass per vehicle, per trip or per company? Can a trailer or a replacement truck differ legitimately? Is a second weighment on one pass normal (gross and tare)?                            | Unknown                                                                   | Mismatch and duplicate rules misfire                  |
| Q31 | What should a different plate do: count, warn, or block (decision B)?                                                                                                                          | Count and warn                                                            | Trucks stay stuck, or fraud passes                    |
| Q32 | What does the soft-pass kiosk send when it has no `vehicleNo`, or a `null` weight? Today both are `400` and the kiosk gives up.                                                                | Always sends all three                                                    | Callbacks are lost                                    |
| Q33 | Who may see plates and weights, from where? Is "local and read only" acceptable, with the WhatsApp digest for the owner?                                                                       | Local, read only                                                          | Privacy, or an unusable page                          |
| Q34 | Who looks at "needs a look", and how fast? What counts as "unreviewed too long"?                                                                                                               | Operator, within a day                                                    | The list grows forever                                |
| Q35 | Does the owner want one view across both weighbridges (a third place to host it)?                                                                                                              | One page per site                                                         | A manual comparison                                   |
| Q36 | Can ANPR expose the plate image for each visit?                                                                                                                                                | No                                                                        | No quick human check                                  |
| Q37 | Can ANPR send the expected `backendId` in `POST /vehicles` (unknown fields are ignored today)? That makes option D possible.                                                                   | No                                                                        | We build a checker we may not need                    |
| Q38 | Could the backend or the kiosk do the comparison instead (the backend already knows the scanned vehicle)?                                                                                      | Controller                                                                | We build in the least natural place                   |

## 17. Review log

Eight read-only reviewers, 2026-12-16. Main changes they caused: stage 0 first with
a stop gate; refused callbacks reconciled and counted; look-alike removed from the
match count; the callback and the comparison separated; one image behind a profile;
a data volume; one config file; a separate port instead of overloading
`CycleObserver`; the route, not the coordinator, writes callback events; late-pass
linking; rebuild from three files; a bounded non-blocking writer; no unauthenticated
write path by default; a daily digest for the owner; scenario IDs, layers and a
measurable exit check for every stage; the F8 survivorship caveat; wrong claims in the
first draft corrected (V-8, the `normaliseVehicleKey` name, the placeholder).
Doc drift found for later: 03 names a `vehicle_pass_unmatched` event that does not
exist, and says the `vehicle_pass` line carries weight and `backendId` (it does not).
