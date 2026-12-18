# 18. Scan-match reconciliation and the owner view

**Status: DRAFT v2 for owner approval (2026-12-16). Stage 0 built (0.8.0). Stage 1, the event file, built (0.9.0, off by default, §7.6). Stage 2, the report (CSV and WhatsApp digest), built (0.10.0, §7.7). The daily report email is built (0.11.0, §7.8). The read-only page is built (0.12.0, §7.9). Missed and not admitted trucks are counted (0.14.0, §7.10). The daily email has a picture (0.15.0), and the page has it too (0.16.0), §7.11. Stages 3 to 5 not built.** Reviewed by eight
read-only reviewers (design, zoom-out, structure, readiness, code facts, ideas,
style, plain-reading); their findings are folded in (§17). v2 adds the owner's
answers of the same day: the kiosk echoes our plate, a pass is one vehicle, ANPR
can send the backend id, and the backend sample (§10). Releases here are
proposals; [15](15-execution-plan.md) wins on any conflict once they are added
there. New questions are **Q28 to Q42** (§16) and move to
[11](11-open-questions.md) on approval.

## 0. What the owner is asked to approve

| #   | Ask                                                                                                                                                                                                                        | Default if you do not answer                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A   | Build **stage 0** first: record every kiosk callback with the reason for any refusal, and compare the **backend id** the kiosk reports with the one ANPR sent. It changes no barrier and no answer. Needs ANPR to send it. | Yes.                                                                   |
| B   | Decide what a **different** scan should do: only count, count and send a WhatsApp alert, or hold the exit barrier for an operator (§6).                                                                                    | Count in the log and `/status`. No alert and no hold until you say so. |
| C   | Allow a second, optional service on each Jetson that asks the backend who was scanned, stores visits and shows a page (D10 to D12, D14).                                                                                   | Not built until stage 0's numbers show it is worth it.                 |
| D   | Say who may see plates and weights on the page, and from where (Q33).                                                                                                                                                      | Only on the Jetson itself, read only, no login.                        |
| E   | Backend URL and credential for the by-id call (Q28). The sample body is enough to design the reader.                                                                                                                       | Stages 2 and 3 are built against a fake until you give it.             |

**One thing to know before you sign.** A page with no login shows plates and
weights to anyone who can reach it, and, if it can write notes, lets that person
clear the "needs a look" list. We therefore make it **read only and local by
default**, and send the owner a **daily WhatsApp summary** instead (D12).

## 1. The goal and the real risk

After every weighment, answer one question: **did the kiosk weigh the same vehicle
the camera saw?** The kiosk cannot tell us (§3, F2), so we compare the two
**backend ids**: the one ANPR found for the truck on the bridge, and the one the
kiosk reports after weighing. Then show the owner how often they agree and list the
visits that need a human look.

Risks in order of cost:

1. **Wrong ticket or fraud.** A driver scans another vehicle's code. The kiosk
   weighs that vehicle without any error and tells us it weighed the plate **we**
   sent. Today nothing in the controller can notice. The money lands on the wrong
   vehicle. This is what the scan check detects.
2. **Trucks stuck on the bridge.** Not caused by a different plate any more: because
   the kiosk echoes our plate, the controller never refuses a callback for that
   reason. The 12 `409`s on wb1 (72 h) are therefore something else (probably
   duplicate sends). Stage 0's reason codes will say what.
3. **Camera misreads.** ANPR then picks a wrong or no backend record. It shows up as
   `DIFFERENT` or `NO_EXPECTED_ID`. The plate cross-check (§9) helps tell a misread
   from a wrong scan.

## 2. Words used here

| Term       | Meaning                                                                                                                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Soft pass  | The kiosk saves the plate we push. If the driver scans a code for another vehicle, it weighs **that** vehicle, raises no error, and calls back with **our** plate and the scanned vehicle's `backendId`. |
| Backend id | The id of the backend record (a UUID, `data.id` in §10). ANPR knows it for the camera's plate; the kiosk reports it for what was scanned.                                                                |
| Scan check | The in-controller comparison of the two backend ids. Pure, in memory, instant. Result `SAME`, `DIFFERENT`, `NO_EXPECTED_ID` or `NO_SCANNED_ID`.                                                          |
| Cycle      | One run of the controller for one truck: admit, position, push to kiosk, weigh, release. See [03](03-cycle-flow.md).                                                                                     |
| Visit      | The record of one truck's cycle plus everything that happened to it later (callback, scan check, backend answer).                                                                                        |
| Late pass  | A callback that arrives after the cycle aborted, accepted for an exit-only cycle. See [03 §7](03-cycle-flow.md).                                                                                         |
| Event file | An append-only file of JSON lines the controller writes. One line per event.                                                                                                                             |
| Checker    | The optional second service in the same image that reads the event file, asks the backend, and builds the plate cross-check, the digest and the page.                                                    |
| Admitted   | The controller accepted the truck and started a cycle (`kind: full`). Exit-only cycles are **not** admitted visits.                                                                                      |
| Weighed    | A `pass` callback was accepted or recorded for the visit.                                                                                                                                                |

## 3. What is known, and from where

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                          | Source                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| F1  | The controller pushes `{vehicleNo, cycleId}` to the kiosk after the truck is positioned.                                                                                                                                                                                                                                                                                                                                      | `cycle-workflow.ts`, `http-kiosk-client.ts`             |
| F2  | The kiosk accepts and saves the plate we push. If the driver scans a code for another vehicle it continues with **that** vehicle, with no error, and its callback reports the plate **we sent** (an echo) with the scanned vehicle's `backendId`. So the callback's `vehicleNo` is never evidence; `backendId` is.                                                                                                            | Product owner, 2026-12-16. Not yet tested on wb2 (Q29). |
| F3  | After weighing the kiosk posts `vehicleNo`, `weight`, `backendId` to `/vehicle-pass`.                                                                                                                                                                                                                                                                                                                                         | [05 §3](05-api-contracts.md), `schemas.ts`              |
| F4  | A backend call by id returns the vehicle record. The sample body is in §10. The URL and credential are not yet supplied.                                                                                                                                                                                                                                                                                                      | Product owner, 2026-12-16 (Q28)                         |
| F5  | Weight and `backendId` are logged only on `weighment_reported` and `late_pass_accepted`. Nothing is stored; `Metrics` keeps 200 records in memory and resets on restart.                                                                                                                                                                                                                                                      | `cycle-coordinator.ts`, `metrics.ts`                    |
| F6  | A callback is accepted only if: the cycle is `full` and the push has started, the slot is not already resolved, and **either** `cycleId` matches (then `vehicleNo` is ignored) **or** the plate keys match (a number-less `failed` matches any active cycle). Otherwise a late-pass check, else `409`.                                                                                                                        | `cycle-coordinator.ts` 552 to 602                       |
| F7  | A `400` (bad body, including `weight: null`, `backendId: null`, or a pass with no `vehicleNo`) and a `403` never reach the coordinator. A `409` carries no reason and no body in the log.                                                                                                                                                                                                                                     | `public-server.ts`                                      |
| F8  | `weight` and `backendId` may be string, number or boolean. Zod drops unknown keys inside `data`; large numbers lose digits after `JSON.parse`.                                                                                                                                                                                                                                                                                | `schemas.ts`, `json-app.ts`                             |
| F9  | A plate that normalises to empty is refused `400` at admission, so no cycle exists for it.                                                                                                                                                                                                                                                                                                                                    | `public-server.ts`, `vehicle-number.ts`                 |
| F10 | `isPlaceholder` is not stored; it is `placeholderKeys.includes(key)` and the config value is not normalised (a `"0000"` entry never matches key `"0"`).                                                                                                                                                                                                                                                                       | `cycle-coordinator.ts`, `service.ts`                    |
| F11 | ANPR **can** send the backend id of the record it matched in `POST /vehicles`. The route's `vehicleRequestSchema` is a plain `z.object`, so today the field would be silently dropped. Adding it as optional is backward compatible both ways.                                                                                                                                                                                | Product owner, 2026-12-16; `schemas.ts`                 |
| F12 | The backend, the kiosk and ANPR **cannot** compare the two for us. The controller must.                                                                                                                                                                                                                                                                                                                                       | Product owner, 2026-12-16                               |
| F13 | One pass is one vehicle. A trailer or replacement truck should **not** differ from the plate.                                                                                                                                                                                                                                                                                                                                 | Product owner, 2026-12-16                               |
| F14 | A backend record has stages (`process: RT_GROSS`, `linqhaul_status: TARE_WEIGHT_COMPLETED`, `tare_weight`, `gross_weight`, `nextAction`). The **same** record can therefore be weighed more than once, tare then gross, in different visits. A repeated `backendId` across visits is normal (Q40).                                                                                                                            | Sample body, §10                                        |
| F15 | The sample's `vehicle_no` is `3422YB`, while the lookup matched on `3422` (`matchType: ALL_DIGITS`) and the plates in wb1's logs are 4-digit numbers (`9101`, `5058`). ANPR's plate may be only the digits of the registration, so a plate comparison needs a rule for that (§9, Q39). The id comparison does not.                                                                                                            | Sample body; wb1 logs                                   |
| F16 | ANPR also sends the **full vehicle number from the backend record** (`data.vehicle_no`, e.g. `3422YB`) next to the camera plate (`3422`), in the same `POST /vehicles`. Optional field, name proposed `backendVehicleNumber` (Q41). It is the number of the record ANPR expects, so the controller can name the **expected** vehicle in any alert without a backend call. The **scanned** vehicle still needs the by-id call. | Product owner, 2026-12-16                               |

**Numbers from wb1, 72 h to 2026-12-16 (counted from `docker logs`).** 41
`/vehicle-pass` answered `200`, 12 answered `409`; 33 `weighment_reported`. Of the
12 refusals, 8 came right after a completed cycle and 4 are unexplained.

**Assumed, not proven:** the 8 are duplicate sends. Why would the kiosk send twice
after a `200`? Unknown. Also assumed: the callback's `backendId` equals the backend
record's `data.id` (the UUIDs in wb1's `weighment_reported` lines look like it).

**What the 33 show.** In all 33 the callback's `vehicleNo` equalled our plate. That
is now explained twice over: the kiosk echoes our plate (F2), and F6 only accepts a
callback whose plate equals ours. It says nothing about whether the right vehicle
was scanned. **We have not measured the wrong-scan rate yet.** That is what stage 0
measures, using the ids.

## 4. Decisions

Status: **Proposed** until the owner approves. Numbering continues from
[01 §5](01-overview-and-scope.md) and [14 §8](14-real-world-scenarios.md).

| #   | Decision                                                                                                                                                                               | Changes                                                       | Status   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| D10 | A durable record of visits: an event file written by the controller, plus an optional checker database. Cycle state stays in memory.                                                   | Reverses D4 and 01 non-goal "persistence, history, dashboard" | Proposed |
| D11 | Backend lookups and reporting live **outside** the hardware path. The scan check itself is an in-memory compare in the controller (D16).                                               | Reverses D7 (hardware only), in part                          | Proposed |
| D12 | A small page, read only and on `127.0.0.1` by default. Notes need a PIN and are off by default. The owner gets a daily WhatsApp digest.                                                | Partly reverses D8 and 01 non-goal "network UI"               | Proposed |
| D13 | One `config.json`. A new optional `ledger` block. Same strict schema, same image-first order as [06](06-configuration.md).                                                             | Replaces the draft's second config file                       | Proposed |
| D14 | One image, a second entry point (`node dist/checker.js`), behind a compose **profile**, off by default.                                                                                | New, see §8                                                   | Proposed |
| D15 | Stage 0 changes **no** answer and **no** barrier timing.                                                                                                                               | New                                                           | Proposed |
| D16 | ANPR sends the expected `backendId` (optional field) in `POST /vehicles`. The controller keeps it on the cycle and compares it with the kiosk's `backendId` when the callback arrives. | Extends [05 §2](05-api-contracts.md)                          | Proposed |

Kept: D5 (the kiosk does not change). Doc updates on approval: 01 §4 and §5, 04 §2
and §8 ("no database"), 05 (§2 new optional field, §5 note, and the stale
`vehicle_pass_unmatched` references in 03), 06, 08 (heading "one image, one
container"), 11, README.

## 5. Stages, with a go or stop gate between each

| Stage | Release (proposed) | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                  | Gate to continue                                                                                                                                                                                                                                                                             |
| ----- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | 0.8.0              | (1) **Record every callback**: raw body, HTTP status, a reason for each refusal (§7.4), the active cycle id and state. (2) **Accept the optional `backendId` from ANPR and run the scan check** on each accepted callback; log `scan_check` and count `SAME`, `DIFFERENT`, `NO_EXPECTED_ID`, `NO_SCANNED_ID` in `/status`. No alert, no hold. Needs ANPR to start sending the id; until then the result is `NO_EXPECTED_ID`. | ANPR sends the id on wb2. Run 7 days. Classify every `409`. Read the `DIFFERENT` count with the operator. If it is near zero, **stop here**. A deliberate wrong scan on wb2 with a **real second pass agreed with the owner** (never a fake plate into live systems) proves the check fires. |
| 1     | 0.8.1              | The event file (§7), off by default. If decision B says alert: a watchman message on `DIFFERENT` (wording added to [16 §5](16-watchman.md)).                                                                                                                                                                                                                                                                                 | wb2, one day: lines match the log; cycle phase p50 and p95 within ±10% of the last 200 cycles; failing-disk tests pass.                                                                                                                                                                      |
| 2     | 0.9.0              | Checker: ingest, backend client (against a **fake** until Q28), plate cross-check, a daily WhatsApp digest and CSV. No page.                                                                                                                                                                                                                                                                                                 | All reconcile, ingest and client rows of §12 pass in CI.                                                                                                                                                                                                                                     |
| 3     | 0.9.1              | Real backend client, shadow mode on wb2.                                                                                                                                                                                                                                                                                                                                                                                     | At least 50 weighed visits or the whole week; every `DIFFERENT` explained; backend success 95% or more; coverage 90% or more.                                                                                                                                                                |
| 4     | 0.10.0             | The page (§11).                                                                                                                                                                                                                                                                                                                                                                                                              | Owner hand-counts ten visits (random, at least one of each result) and agrees on agreement, coverage and not-weighed.                                                                                                                                                                        |
| 5     | later              | wb1 rollout, then decision B with the numbers.                                                                                                                                                                                                                                                                                                                                                                               | Owner decision recorded in [11](11-open-questions.md).                                                                                                                                                                                                                                       |

**Why this order.** The zoom-out review's point stands: the controller is the least
natural place for a billing-integrity report. But the owner confirmed (F12) that no
one else can compare. With ANPR sending the id, the comparison itself is a few lines
in the controller and needs no backend call, no database and no second service.
Stage 0 may be all that is needed. Stages 2 to 4 only add **naming** the scanned
vehicle, history, a page and a digest.

## 6. The behaviour question (decision B)

Because the kiosk echoes our plate (F2), the controller **accepts** the callback and
opens the exit as it does today. By then the kiosk and the backend have recorded the
weighment against the scanned vehicle. Nothing in this plan can undo that.

What the controller can do when the scan check says `DIFFERENT`:

| Option | Action                                                                                            | Cost                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| (a)    | Count it and log it. Nothing else.                                                                | Nobody is told in time.                                                                    |
| (b)    | (a) plus a WhatsApp alert naming both ids and the plate we sent, so someone can check the ticket. | A message may be wrong if ANPR picked the wrong record. Rate-capped with the other alerts. |
| (c)    | (b) plus hold the **exit barrier** until an operator releases the truck.                          | A trapped truck, and it does not undo the weighment. Highest risk. Not recommended first.  |

Recommended: (a) for the first week, then (b). (c) only after real numbers. With
`NO_EXPECTED_ID` or `NO_SCANNED_ID` the controller never holds a truck. This is a
**safety and money** decision for the owner and is not in this plan.

## 7. The event file

### 7.1 Line format `v:1`

One JSON object per line, UTF-8, ends with `\n`, at most 8 KiB (a longer body is
truncated and `"trunc":true`). Common fields: `v`, `seq` (per file), `boot` (random
id per process start), `ts` (ISO 8601 UTC, wall clock), `mono` (monotonic ms), `ev`,
`wb` (weighbridge id).

| `ev`         | Fields                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boot`       | `version`. Lets the checker see a restart (a cycle with no end becomes `NOT_WEIGHED (restart)`).                                                                                                                                                                                                                                                          |
| `arrival`    | `cycleId`, `side`, `plate` (display), `key`, `placeholder`, `kind` (`full` or `exit_only`), `lateOf?` (the aborted cycle's id), `expectedBackendId` and `expectedVehicleNumber` (from ANPR, or null)                                                                                                                                                      |
| `positioned` | `cycleId`                                                                                                                                                                                                                                                                                                                                                 |
| `pushed`     | `cycleId`, `attempt`                                                                                                                                                                                                                                                                                                                                      |
| `cycle_end`  | `cycleId`, `outcome`, `reason`, `forced`, `totalMs`, `phases`                                                                                                                                                                                                                                                                                             |
| `kiosk_cb`   | `cbId` (`boot:seq`), `cycleId` or null, `httpStatus`, `answer` (`matched`, `late_pass`, `unmatched`, `shutting_down`, `invalid`, `forbidden`), `why` (refusal reason, §7.4), `kind` (`pass` or `failed` or null), `body` (the raw text exactly as received, plus the parsed form), `key`, `backendId` (as received), `scan` (the scan check result, §9.1) |
| `operator`   | `cycleId`, `action` (`reset`, `force`, `skip`, `call_next`, `hold`)                                                                                                                                                                                                                                                                                       |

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
  information only (`repeat_in_day`), not a duplicate: one record is weighed twice,
  tare then gross (F14, Q40). A missing `backendId` has no duplicate key.
- If a second pass differs in weight after parsing, set `conflicting_duplicate`. The
  first in `seq` order wins the visit.

### 7.4 Refusal reasons (`why`)

`no_active_cycle`, `plate_differs`, `push_not_started`, `already_resolved`,
`exit_only_cycle`, `late_window_expired`, `late_sensors_refused`, `bad_body`,
`forbidden_source`, `shutting_down`. This is what turns "12 unexplained 409s" into
a count per cause.

### 7.5 The stage 0 code change

Small and contained; it touches the safety path, so it has its own tests (RC-S1 to
RC-S13, RC-K1, RC-K3, RC-K4, RC-K7 to RC-K10).

- `vehicleRequestSchema` gets two optional fields: `backendId` (string or safe
  integer, at most 100 characters) and `backendVehicleNumber` (string, at most 30
  characters, trimmed; F16). A bad value is treated as absent, never a `400`.
- The cycle keeps `expectedBackendId` and `expectedVehicleNumber`. The first of each
  wins (RC-S6). The camera plate stays the one we push to the kiosk and show on the
  sign, as today (Q42 asks whether that should change).
- `scan_check` log lines and the alert text carry the expected full number, so a
  `DIFFERENT` reads "expected 3422YB (id ab24…), kiosk weighed id 91cf…".
- `reportWeighment` returns a reason for every refusal (§7.4) and the `scan` result.
  `CallbackResult` grows from four values to a small object; the route and the log
  line use it.
- The route logs the raw body of every callback, including `400`. A `403` is refused
  before the body is read (an existing rule), so it logs only the source IP.
- **Built as 0.8.0, with one deviation:** a refused callback is logged with its `why`
  and counted, but **not** scan checked (there is no cycle to take an expected id
  from). Accepted callbacks and late passes are checked.
- One `scan_check` log line per callback and `Metrics` counters, shown in `/status`.
- No new config key, so no image-before-config ordering for this release.

### 7.6 Stage 1 as built (0.9.0)

Built smaller than §7.1 and §7.2, to keep the controller simple. The differences:

- **No new events.** The file holds the existing log events, listed in
  `src/ledger-contract/index.ts`: `service_started` (version only), `cycle_started`,
  `cycle_completed`, `cycle_aborted`, `vehicle_pass_received`, `weighment_reported`,
  `weighment_refused`, `late_pass_accepted`, `late_pass_refused`,
  `anpr_record_changed`, `operator_action`, `operator_forced`. They carry the same
  fields as the log line, so the checker joins them on `cycleId`. The `arrival`,
  `positioned`, `pushed`, `cycle_end` and `kiosk_cb` events of §7.1 are not written.
  Added in stage 2 if the checker needs them.
- **`cycle_phase` (0.18.0, for the camera service, [19](19-cycle-cameras.md)).** One line per moment of a
  cycle: `{phase, cycleId, side, backendId}`, and `lateOf` on a late pass. `phase` is `detected`, `entering`
  (entry boom opened), `positioned`, `weighed` (a kiosk pass), `exiting` (exit boom opened) or `exited` (the
  platform is clear). `side` is the side the truck arrived from. A forced cycle has no `positioned`, a failed
  weighment no `weighed`, and a cycle that times out waiting for the platform to clear no `exited`. With
  `queue.enabled` `exited` is written by the leaving poller, in the same place as `handover_done`.
  The checker ignores it.
- Common fields: `v` (1), `seq` (per file, restarts at 1 in each new file), `boot`
  (random per start), `ts`, `ev`, `wb`. There is no `mono`.
- **Hook:** `PinoLogger` hands each listed event to the writer, before the log level
  check, so `logLevel: error` does not thin the file. The application layer has no
  new port and no change.
- **Writer:** `infrastructure/ledger/jsonl-ledger-writer.ts`: queue of 1000 (drops the
  oldest), one batch and one `datasync` at a time, line limit 8 KiB (a longer one is
  written as its head with `"trunc":true`), a half-written last line is ended and
  `seq` carries on. Rotation by rename at `ledger.maxBytes` and at midnight UTC
  (`events-<UTC stamp>.jsonl`). The controller never deletes.
- A bad disk: `ledger_unwritable` warning at most once a minute, lines are dropped and
  counted, the open is retried every 30 s. `/admin/status` has `ledger`
  (`{ok, queued, dropped, lastErrorAt}`, `null` when off). The controller carries on.
- **Not built:** the watchman problem after 3 minutes of `ok:false` (§7.2). The file
  is off by default and for one day on wb2, so the status field is enough for now.
- **Config:** `ledger.enabled` (default `false`), `ledger.path` (absolute, default
  `/app/data/ledger`), `ledger.maxBytes` (default 64 MiB, at least 1024). Deploy the
  image first, then add the key.
- **Storage:** a Docker **named volume** `data` mounted at `/app/data` (the image
  creates `/app/data/ledger` owned by the service user, so it is writable on every
  host, whichever script version ran the update). It survives updates and
  `uninstall`. Read it with `wb-controller ledger [lines]`. The checker (stage 2)
  mounts the same volume read-only.
- Gate (§5): wb2, one day: lines match the log, cycle phase p50 and p95 within ±10% of
  the last 200 cycles, failing-disk tests pass (they do, in CI).

### 7.7 Stage 2 as built (0.10.0)

Much smaller than §8, §9 and §11. Nothing new runs all day.

- **A command, not a service.** `wb-controller report [--day today|yesterday|YYYY-MM-DD]
[--csv] [--send]` runs `node dist/checker.js` inside the running container, reads the
  event files from the `data` volume, and prints. It has no database: it rebuilds the day
  from the files each time (about 11 trucks a day, so milliseconds). No compose profile,
  no second container, no `WB_LEDGER`, no rollback ordering. A run cannot touch a cycle.
- **Layering.** `src/checker/` (pure: `visits.ts`, `report.ts`, `run.ts`) imports nothing
  of the controller, enforced by `eslint.config.js`. `src/checker.ts` is the entry, and
  `infrastructure/ledger/read-ledger.ts` reads the files (archives by name, then the
  current one).
- **A visit** is one `cycle_started`. Its result comes from the controller's own
  `scan` field on `weighment_reported` (or `late_pass_accepted`, which now carries
  `lateOf`, the aborted cycle it settles): `SAME`, `DIFFERENT`, `NO_EXPECTED_ID`,
  `NO_SCANNED_ID`. A `DIFFERENT` whose scanned number has the same digits as the camera plate
  is the same truck on a second backend record (`3550` and `3550ML`): it counts as `SAME` and
  carries the flag `duplicate_record` (0.22.0). Otherwise `WEIGH_FAILED`, `NOT_WEIGHED` (with the abort reason, or
  `restart` when a later `service_started` follows) or `OPEN`.
- **Flags:** `late_pass`, `duplicate_record`, `operator_action`, `plate_disagrees`,
  `anpr_record_changed`, `duplicate_callback`, `multi_backend_id`, `aborted_after_pass`. A refused callback with
  no visit is counted as "not matched to a truck".
- **Day** = the site day in `ledger.timeZone` (default `Asia/Muscat`), from 06:00 local
  to 06:00 the next morning (0.17.0). It is named by the date it started: 2026-12-17 is 06:00 on the
  17th to 06:00 on the 18th. A percentage is shown only from 20 checked visits.
- **Digest** = one line in plain words through the existing `watchman.whatsapp` gateway
  (counts, then each scan that does not match, with both short codes and the time).
  `--send` exits `1` if there is no gateway or it refuses. The email is the scheduled report (§7.8); this one is run by hand.
- **CSV** columns: `day,time,side,plate,result,why,expected_number,expected_code,
scanned_code,weight,flags`. A field starting with `=`, `+`, `-` or `@` gets a `'`.
- **Not built (deferred to stage 3 with the real backend):** the backend by-id client
  and its port, naming the scanned vehicle, `backend.jsonl`, the plate cross-check
  part 2, SQLite, the page, the review notes, retention, the lookalike flag, the
  `repeat_in_day` and weight flags. Dedup by `(boot, seq)` is **not** done, because
  `seq` restarts in each file; each file is read once.

### 7.8 Daily report email (0.11.0)

Owner decision (2026-12-16): email the report every day, and for `DIFFERENT` **only show it**
(count, percentage of all weighed trucks, and the list). No alert and no hold. So stage 5 is
reduced to "enable the event file on wb1".

- `wb-controller report --email` sends the chosen day now (a test). The service sends
  **yesterday** by itself each morning, after `ledger.report.at` (default `07:00`, site time).
- **Subject:** `WB02 2026-12-16: 1 of 6 handled trucks differ (16.7%), 1 missed`. **Body:** trucks
  weighed, handled, different and same (count, of handled, percentage), missed and not admitted
  (count, of all weighed, percentage), could not check, failed, not weighed, other refused
  callbacks, and each scan that differs, each missed truck and each not admitted truck.
  **Attachment:** the day's CSV.
- The percentage is shown from the first truck. Different and Same are of the **handled** trucks
  (those with a cycle, so with an expected id to compare). A truck with no code on one side counts
  in the handled total. Missed and not admitted are of all weighed trucks.
- It runs inside the service (one minute timer), so it needs no host cron and no sudo. The sent
  day is in `report-sent` next to the event file. Config and rollback: [06](06-configuration.md).
- The WhatsApp digest (`--send`) uses the same wording and stays available, unscheduled.

### 7.9 Stage 4, the page, as built (0.12.0)

A much smaller page than §8 describes: read only, no review notes, no SQLite.

- Port **8090** on each weighbridge host, plain HTTP, with an optional password (`ledger.page.token`; none means no login,
  [06](06-configuration.md)). It is a second Fastify app in the same service and reads the event
  files on each request. It has two routes, `/` and `/report.csv`, and refuses every other path
  and method.
- `/` shows the day's totals with the difference count and percentage, a table of every truck
  (time, side, plate, result, why, expected number, expected and scanned codes, weight, flags),
  and the weighings that had no cycle (as MISSED, NOT_ADMITTED and so on, §7.10). `?day=`,
  `?only=different` and `?only=missed` as in 06.
- Everything the camera or kiosk sent is HTML-escaped, and the response has a strict
  `Content-Security-Policy`.
- Review notes, the backend name of the scanned vehicle and any write action are not built.

### 7.10 Missed and not admitted trucks, as built (0.14.0)

Sometimes ANPR does not detect a truck, the driver takes it onto the platform anyway and scans at
the kiosk. The kiosk reports the weighing and the controller has no cycle for it.

- **Counted from the callback:** a kiosk `pass` that the controller refused with no visit to put
  it in (`weighment_refused`, with `outcome`, `vehicleNo`, `weight`, `backendId`).
- **Told apart by ANPR sightings.** From 0.14.0 `admission_rejected` is in the event file. A
  sighting is an `admission_rejected` or a `cycle_started` plate within **5 minutes before or
  after** the callback that agrees with the kiosk's number (exact, or the camera digits against the
  kiosk's full number: `2614` and `2614HM`).
  - **MISSED**: no sighting. ANPR did not detect the truck. Cause `not_detected`.
  - **NOT_ADMITTED**: a sighting. ANPR sent the plate and the controller did not start a cycle.
    The cause is the refusal reason (`bridge_busy`, `exit_end_high`, `platform_occupied`,
    `waiting_turn`, and so on), so sensor and queue faults show up here and not as camera misses.
    When the refusal came from a sensor reading (`exit_end_high`, `middle_high`, `pad_occupied`,
    `sensors_unknown`, `sensors_unreadable`) the cause is written
    `position_sensor_fault (exit_end_high)`: the truck was ours to admit and the sensor stopped it.
    The email, digest and page count these as "of which position sensor fault".
  - **NO_CYCLE**: the callback is from before the first 0.14.0 start, so sightings were not
    recorded and the cause is not known. This is only a transition for the first days.
  - **REFUSED**: a failed weighing, or a callback for a truck that did have a cycle
    (`late_window_expired`, `cycle_id_differs`, `already_resolved`). Listed, not counted as missed.
- **Metrics:** total weighed = handled + missed + not admitted + NO_CYCLE. Missed and not admitted
  are shown as a count of the total and a percentage. Different and Same stay a share of the
  handled trucks, because only they have an expected id.
- **Output:** the digest, the email (subject and body), the CSV (rows `MISSED`, `NOT_ADMITTED`,
  `NO_CYCLE`, `REFUSED`, in time order with the visits, empty side and expected columns) and the
  page (rows, totals, `?only=missed`).
- **A repeat** of the same weighing (same backend id and weight) within 30 minutes is flagged
  `duplicate` and still counted: every weighment is logged individually.
- **Not covered:** a callback that never reached the controller (it was down), a placeholder
  plate that was refused (it cannot agree with the kiosk number, so it shows as missed), and the
  exit boom for a missed truck once booms are on (nothing opens it, it needs an operator).

### 7.11 The picture in the daily email, as built (0.15.0)

The daily email now also has an HTML body, so a person who does not read tables can see the day. The
plain text body and the CSV stay as they were, for programs that show only text.

- **One weighbridge, one day.** Each Jetson builds it from its own event file and sends its own
  email, so every weighbridge gets its own picture. No new config key.
- **The day** is 06:00 to 06:00 (0.17.0), so the parts in order are daytime (06:00 to 18:00), evening
  (18:00 to 24:00) and early morning (00:00 to 06:00 of the next calendar day). A part that has not
  started yet says so, and night is not compared with day until the day is over.
- **Content, in plain words:** a success score (smiley, percentage, stars, ten little trucks), a
  coloured bar of what happened to every truck, night against day, a short story and what the
  colours mean.
- **Success** = trucks whose scan was the same, out of every truck the kiosk weighed or that was
  missed, not admitted, left early or failed. A refused callback is not a truck and is not counted.
- **Night** is the evening and the early morning (18:00 to 06:00) and **day** is 06:00 to 18:00. Night and day are compared
  only when each has **10 trucks**. Otherwise the picture says there are too few to say. A gap of
  **15 points** or more is called worse.
- **Email-safe:** tables and inline styles only. No script, no link, no image and no web font.
- **On the page too (0.16.0):** `/picture?day=YYYY-MM-DD` on port 8090 shows the same picture, with
  links to the previous and next day, the table and the CSV. The table page links to it. Same
  password rule as the rest of the page.

### 7.12 Backend outages and unconfirmed reads (0.22.0)

The success score fell on 17 Dec for two reasons the report could not tell apart from a camera
that misses trucks: the backend could not be reached for hours, and the backend did not know some
trucks the camera read correctly.

- **Outage probe.** With `ledger.backendProbe` set (`url`, `intervalS` 60, `timeoutMs` 5000, see
  [06](06-configuration.md)) the controller requests `url` every `intervalS`. Any answer, even an
  error status, counts as reachable: only no answer within `timeoutMs` counts as down. Plain TCP is
  not used, because on 17 Dec a bad route let the connection open and then hung every TLS
  handshake. Two failed checks in a row are an outage: `backend_unreachable` (with `since`, the
  first failed check) is written once, and `backend_reachable` (with `since`) when it answers
  again. The probe runs also during a cycle, since it only reads from the backend's address. It
  is off unless the key is set.
- **In the report.** The checker builds the outages from those events (a restart closes an open
  one). A truck weighed from the start of an outage to **5 minutes after its end** (ANPR reads it
  a few minutes before the kiosk weighs it) is an outage-hour truck. Email, page and picture show
  **both numbers**: `Success` for every truck, and `Without the hours the backend could not be
reached` beside it, with the hours (`11:00 to 13:00`). With no outage only the first is shown.
- **Unconfirmed reads.** The gate sends a read the backend did not confirm to
  `POST /api/v1/unconfirmed` ([05](05-api-contracts.md) §2a): `vehicleNumber`, `side`, and `result`
  `not_found` or `error`. The controller only writes `anpr_unconfirmed` to the event file. A
  kiosk weighing with no cycle that has such a read within the same 5 minute window (and no
  cycle or refusal sighting) is **NOT_FOUND** (cause `backend_not_found`, "Backend did not find")
  or **BACKEND_ERROR** (cause `backend_error`, "Backend gave no answer"), and not MISSED. A cycle or
  refusal sighting for the same truck wins: it was handed over, so it is NOT_ADMITTED.
  They count in the total like missed and not admitted trucks.
- **Not built:** "Backend matched only part" is not a group. From edge 1.15.0 the gate hands a
  partial match to the controller as a normal cycle, so it is scored SAME or DIFFERENT like any other.
  An unconfirmed read posted from an edge older than the controller change is a missed truck, as before.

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
controller compares ids, with no backend call) is **now the first step** (D16, F11,
F12): it is a pure in-memory compare. The checker only adds the by-id backend call, so
an alert can name the scanned vehicle, plus history, a digest and a page.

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

## 9. Results and KPIs

Two layers, because a callback fact is not a visit result, and because the id
comparison needs no backend while the plate cross-check does.

**Callback status** (per callback): accepted, refused (with `why`), duplicate,
orphan, late pass.

### 9.1 The scan check (controller, instant)

Compare ANPR's `backendId` with the kiosk's. Both go through `String(x).trim()` and
are lowercased. No plate is involved, so there is no look-alike or digits problem.

| Result           | Meaning                                                                                                   | In the ratio? |
| ---------------- | --------------------------------------------------------------------------------------------------------- | ------------- |
| `SAME`           | The kiosk weighed the record ANPR expected                                                                | yes           |
| `DIFFERENT`      | Both ids present and not equal: a wrong code was scanned, or ANPR picked the wrong record                 | yes           |
| `NO_EXPECTED_ID` | ANPR sent no id (placeholder plate, no backend record, or an old ANPR). Counted so we see ANPR's coverage | no            |
| `NO_SCANNED_ID`  | The kiosk callback had no `backendId`                                                                     | no            |

Visit outcomes that carry no check: `WEIGH_FAILED` (kiosk said `vehicle failed`) and
`NOT_WEIGHED` (cycle ended with no accepted pass; the reason is shown: timeout, left,
operator, restart). **A refused callback that still carries a `backendId` is checked
too** and shown as "refused, but checked", so refused visits do not leave the ratio.

**Precedence, first hit wins:**

1. callback with no cycle → orphan (a callback row, not a visit)
2. operator action and no pass → `NOT_WEIGHED` + flag `operator_action`
3. cycle ended with no accepted pass → `WEIGH_FAILED` or `NOT_WEIGHED`
4. no scanned id → `NO_SCANNED_ID`
5. no expected id → `NO_EXPECTED_ID`
6. equal → `SAME`, else `DIFFERENT`

### 9.2 The plate cross-check

**Part 1, in the controller, free (F16).** ANPR sends both the camera plate and the
backend's full number for the record it picked, so the controller checks them against
each other at admission, with no backend call. Result `PLATE_AGREES` (basis `exact` or
`digits`, rule below) or `PLATE_DISAGREES`. A disagreement means ANPR picked a record
for a different plate, so it is an early warning of a camera misread. It is logged and
counted, and it does not change 9.1.

**Part 2, in the checker, needs the backend.** Looks up the kiosk's `backendId`, takes `data.vehicle_no` and compares it with the
plate ANPR expected. It does **not** change the result in 9.1. It names the scanned
vehicle, so an alert can say "scanned a pass for **5058YB**, expected **3422YB**".

Rule (config `compare`, default `digits`):

- Both keys equal → basis `exact`.
- ANPR's key is all digits and equals the digit run of the backend plate (`3422` vs
  `3422YB`) → basis `digits`. This is weaker: `3422YB` and `3422AB` both qualify, so
  the page shows the basis and counts the two separately.
- Otherwise they disagree.

Flags from the cross-check:

- `backend_plate_disagrees`: ids are `SAME` but the plates disagree. A data-quality
  problem in ANPR's or the backend's plate.
- `same_plate_other_record`: ids are `DIFFERENT` but the **plates** agree. The vehicle
  has two open records (for example tare and gross), so this is probably not a wrong
  scan. Shown as "needs a look", not as a mismatch.
- `lookalike`: the plates differ but are equal after folding `O,Q,D→0`, `I,L→1`,
  `B→8`, `S→5`, `Z→2` (table in `src/domain/lookalike.ts`, applied after
  `normaliseVehicleKey`, whole string). A flag only, never a match. It is not
  position-aware, so the page shows both plates with the differing characters marked.

### 9.3 Other flags

`weight_outlier`, `conflicting_duplicate`, `multi_backend_id` (two ids in one cycle),
`operator_action`, `timing` (callback before `positioned`, or under N seconds after
it), `plate_changed` (a second plate pushed in the same cycle), `repeat_in_day`.

**A repeated `backendId` across visits is normal** (F14: tare, then gross), so
`repeat_in_day` is information only and never a problem by itself. It becomes a
flag worth reading only above the maximum stages for a pass (Q40). Within one visit,
the same id twice is a **duplicate** (first wins; a different weight sets
`conflicting_duplicate`).

Later, once there is data, a weight sanity flag from the backend record: a
gross weight at or below the record's `tare_weight`. Deferred.

The result is a **pure function** of its inputs. A re-check replaces the cross-check
and keeps the history.

### 9.4 Headline and KPIs

**Headline.** "Scan agreement: x of n checked." Always show the raw counts. Below 20
checked, show "too few visits" and no percentage (at about 11 trucks a day, one
different scan moves the ratio by about 9 points). **Coverage** = checked ÷ all
weighed visits, including refused-but-checked ones; a high ratio with low coverage is
shown as a warning, never as good news. At a denominator of 0, show "n/a". The label
says "same record scanned as the camera found", not "driver compliance".

KPIs, only those tied to the question: `SAME` and `DIFFERENT` counts, `NO_EXPECTED_ID`
rate (this is ANPR's coverage), `NO_SCANNED_ID`, not-weighed, failed-weigh, duplicate
and orphan callbacks, `same_plate_other_record`, `backend_plate_disagrees`, and, once
the checker runs, backend health (success rate, median latency, queue depth) and
unreviewed more than 24 h. Trends, per-hour views, p95 and the weight-outlier limit
wait until there is data.

## 10. The backend client

The by-id response (sample from the owner, 2026-12-16; the URL and credential are
not yet given). Only the fields we use are kept; the rest is ignored:

```json
{
  "message": "Success",
  "matchType": "ALL_DIGITS",
  "matchedValue": "3422",
  "data": {
    "id": "ab24acd3-451b-4916-8e1f-4dd822b18c5b",
    "vehicle_no": "3422YB",
    "process": "RT_GROSS",
    "linqhaul_status": "TARE_WEIGHT_COMPLETED",
    "tare_weight": "22540.000",
    "gross_weight": null,
    "gate_no": "1"
  }
}
```

Mapping: `ok.vehicleNo = data.vehicle_no`. `data.id` must equal the id we asked for,
otherwise `bad_shape`. `data.vehicle_no` may be empty or null (`ok` with
`vehicleNo: null`). `matchType` and `matchedValue` look like part of a plate lookup,
so the client does not rely on them, and Q28 asks whether the by-id call returns
them. `tare_weight`, `gross_weight`, `process` and `linqhaul_status` are stored in the
raw subset for the page and for the deferred weight check. Weights are strings.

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
- **Time:** site-local `timezone` in config; the site day runs from 06:00 to 06:00 the next morning.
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

| ID    | Type | Scenario                                                                                                                    | Expected                                                                                                   | Layer | Stage |
| ----- | ---- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----- | ----- |
| RC-D1 | P    | Drives on, scans own pass                                                                                                   | scan check `SAME`                                                                                          | R     | 0     |
| RC-D2 | N    | Scans another vehicle's code. The kiosk weighs it without error and calls back with **our** plate and the other `backendId` | accepted and answered `200` as today; `scan_check` = `DIFFERENT`; alert or hold only if decision B says so | H, R  | 0     |
| RC-D3 | E    | Double tap: the same `backendId` twice in one visit                                                                         | one visit, second is a duplicate, first wins                                                               | I     | 2     |
| RC-D4 | E    | Scans, then drives off before the kiosk answers                                                                             | abort; a late callback within the window is `late_pass` on the same visit, else orphan                     | H, I  | 0, 2  |
| RC-D5 | E    | No pass, kiosk fails                                                                                                        | `WEIGH_FAILED`                                                                                             | R     | 2     |
| RC-D6 | E    | Scanned code is a trailer or the company's other truck                                                                      | not legitimate (F13): `DIFFERENT`, handled like RC-D2                                                      | R     | 0     |
| RC-D7 | E    | Two trucks drive on together                                                                                                | two `backendId`s in one cycle set `multi_backend_id`                                                       | R     | 2     |
| RC-D8 | E    | The same pass weighed again in another visit (tare, then gross)                                                             | normal; `repeat_in_day` is information only (F14)                                                          | R     | 2     |

### Vehicle and camera

| ID    | Type | Scenario                                | Expected                                                                                                                | Layer | Stage |
| ----- | ---- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| RC-V1 | P    | Plate read right, ANPR finds the record | ANPR sends its id; `SAME`                                                                                               | R     | 0     |
| RC-V2 | E    | Camera reads `8` for `B`                | ANPR finds no record or another one: `NO_EXPECTED_ID` or `DIFFERENT`; the cross-check shows `lookalike`                 | R     | 2     |
| RC-V3 | N    | Camera reads a different real plate     | ANPR sends another record's id: `DIFFERENT` (a misread looks like a wrong scan until the cross-check names both plates) | R     | 0, 2  |
| RC-V4 | E    | Camera sends the placeholder            | no id: `NO_EXPECTED_ID`                                                                                                 | R     | 0     |
| RC-V5 | E    | Spaces, dashes, case                    | ids: `String().trim()` lowercased; plates (cross-check): `normaliseVehicleKey`                                          | R     | 0, 2  |
| RC-V6 | E    | Kiosk `vehicleNo` is a JSON number      | parsed as today; one shared function                                                                                    | H     | 0     |
| RC-V7 | E    | Plate normalises to empty               | `400` at admission, no visit (F9). The refused request is logged                                                        | H     | 0     |
| RC-V8 | E    | Second plate pushed in one cycle        | flag `plate_changed`                                                                                                    | R     | 2     |

### Kiosk

| ID     | Type | Scenario                             | Expected                                                                                                                                                                                                                                                                       | Layer | Stage |
| ------ | ---- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| RC-K1  | P    | Callback with all three fields       | recorded with raw body                                                                                                                                                                                                                                                         | L, H  | 0, 1  |
| RC-K2  | E    | Pass without `backendId`             | accepted as today; `NO_SCANNED_ID`                                                                                                                                                                                                                                             | R     | 0     |
| RC-K3  | E    | `weight` or `backendId` is `null`    | `400` today (F7); body logged; decision in Q32                                                                                                                                                                                                                                 | H     | 0     |
| RC-K4  | E    | Pass with no `vehicleNo`             | `400` today (F7); body logged. If the soft-pass kiosk sends none, Q32                                                                                                                                                                                                          | H     | 0     |
| RC-K5  | E    | Weight as text, number or with units | parsed leniently, raw kept                                                                                                                                                                                                                                                     | I     | 2     |
| RC-K6  | E    | Second callback, different weight    | both kept; first wins; `conflicting_duplicate`                                                                                                                                                                                                                                 | I     | 2     |
| RC-K7  | E    | Callback after cycle ended           | `late_pass` if in the window and the reason allows, else orphan                                                                                                                                                                                                                | H     | 0     |
| RC-K8  | E    | Callback plate differs from ours     | Refused `plate_differs`, body kept. Since 0.20.1 a cycle key of digits only (`4739`) also matches a kiosk key with the same digits (`4739MK`), because the camera often reads only the digits and the kiosk sends the full number. A cycle key with letters must match exactly | H     | 0     |
| RC-K9  | E    | Kiosk sends `cycleId` back           | matched by `cycleId` first (as today); `vehicleNo` ignored                                                                                                                                                                                                                     | H     | 0     |
| RC-K10 | E    | Callback arrives before `positioned` | refused `push_not_started`; flag `timing`                                                                                                                                                                                                                                      | H, R  | 0, 2  |
| RC-K11 | N    | Kiosk down or slow                   | existing retries; `NOT_WEIGHED` if no pass                                                                                                                                                                                                                                     | R     | 2     |

### Scan check (stage 0)

| ID     | Type | Scenario                                                                            | Expected                                                             | Layer | Stage |
| ------ | ---- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----- | ----- |
| RC-S1  | P    | ANPR sends an id, the kiosk reports the same one                                    | `SAME`, logged and counted                                           | H, R  | 0     |
| RC-S2  | N    | The ids differ                                                                      | `DIFFERENT`; the answer, the barriers and their timing are unchanged | H     | 0     |
| RC-S3  | E    | ANPR omits the id (old ANPR)                                                        | request accepted as today; `NO_EXPECTED_ID`                          | H     | 0     |
| RC-S4  | E    | The id has other case or spaces                                                     | equal after `trim` and lowercase                                     | R     | 0     |
| RC-S5  | E    | The id is not a string or number, or is over 100 characters                         | treated as absent and logged; never a `400`                          | H     | 0     |
| RC-S6  | E    | ANPR posts the active plate again with a different id                               | first id kept, second logged, flag `id_changed`                      | H     | 0     |
| RC-S7  | E    | Late pass                                                                           | kiosk id compared with the original visit's expected id              | H     | 0     |
| RC-S8  | E    | Ids differ but the plates agree (two open records for one vehicle)                  | `DIFFERENT` + `same_plate_other_record`, shown as "needs a look"     | R     | 2     |
| RC-S9  | E    | Checker or backend down                                                             | scan check still reported; the cross-check stays pending             | R     | 2     |
| RC-S10 | E    | The scan check throws                                                               | caught and logged; no effect on the answer or any barrier            | L     | 0     |
| RC-S11 | E    | ANPR sends the full number and it agrees with the camera plate (`3422YB` vs `3422`) | `PLATE_AGREES`, basis `digits`                                       | R     | 0     |
| RC-S12 | E    | ANPR sends a full number for another plate (`5058YB` vs `3422`)                     | `PLATE_DISAGREES`; logged and counted, nothing else changes          | R     | 0     |
| RC-S13 | E    | Only one of the two new fields is sent                                              | each is used on its own; the missing one is absent, never a `400`    | H     | 0     |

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
| RC-B6  | E    | Record has no vehicle number                   | cross-check `UNVERIFIED(empty)`; the scan check is unaffected                            | B, R  | 2     |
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

| #   | Question                                                                                                                                                                                                                                    | Current assumption                     | What breaks if wrong                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------- |
| Q28 | The by-id backend call: URL, auth, latency, rate limit, whether the record exists the moment the kiosk calls back, and whether it returns `matchType` and `matchedValue`. **Sample body received.**                                         | Unknown                                | Stages 2 and 3 stay on a fake                           |
| Q29 | ~~Does the kiosk ignore our plate?~~ **Answered 2026-12-16:** it echoes ours and weighs the scanned vehicle (F2). **Still to do:** one deliberate wrong scan on wb2 with a real second pass, and what the printed ticket shows.             | As answered                            | The scan check would never fire                         |
| Q30 | ~~One pass per vehicle, per trip or per company?~~ **Answered:** one vehicle, no trailer or replacement (F13). A second weighment on one record is normal (F14); see Q40.                                                                   | As answered                            | `DIFFERENT` would include legitimate cases              |
| Q31 | What should a `DIFFERENT` scan do: (a) count, (b) alert, (c) hold the exit (decision B, §6)?                                                                                                                                                | (a), then (b)                          | Fraud unnoticed, or a trapped truck                     |
| Q32 | What does the kiosk send when it has no `backendId`, or a `null` weight? Today both are `400` and the kiosk gives up. (A missing `vehicleNo` should not happen, since it echoes ours.)                                                      | Always sends both                      | Callbacks are lost                                      |
| Q33 | Who may see plates and weights, from where? Is "local and read only" acceptable, with the WhatsApp digest for the owner?                                                                                                                    | Local, read only                       | Privacy, or an unusable page                            |
| Q34 | Who looks at "needs a look", and how fast? What counts as "unreviewed too long"?                                                                                                                                                            | Operator, within a day                 | The list grows forever                                  |
| Q35 | Does the owner want one view across both weighbridges (a third place to host it)?                                                                                                                                                           | One page per site                      | A manual comparison                                     |
| Q36 | Can ANPR expose the plate image for each visit?                                                                                                                                                                                             | No                                     | No quick human check                                    |
| Q37 | ~~Can ANPR send the expected `backendId`?~~ **Answered: yes** (F11). Details in Q41.                                                                                                                                                        | As answered                            | None                                                    |
| Q38 | ~~Could the backend or the kiosk compare instead?~~ **Answered: no, the controller must** (F12).                                                                                                                                            | As answered                            | None                                                    |
| Q39 | ANPR's plate is the digits only (wb1 logs) and the backend number is the full one (F16). Is a digits-only agreement acceptable, or must the controller require more?                                                                        | Digits only                            | The plate cross-check rule (§9.2) is wrong              |
| Q40 | How many weighments can one pass legitimately have (tare, gross, others)? What do `process` and `nextAction` mean? Is the id the same for all of them?                                                                                      | Two, same id                           | `repeat_in_day` flags normal trips                      |
| Q41 | The exact names and types of the two new fields in `POST /vehicles` (proposed `backendId`, `backendVehicleNumber`), and what ANPR sends when it has none (omits, null, or empty). Does the full number come from the same lookup as the id? | `backendId`, string, omitted when none | `NO_EXPECTED_ID` everywhere, or a `400` from the schema |
| Q42 | Should the controller push the **full** backend number to the kiosk and the sign instead of the camera digits? It changes what the driver sees and what the kiosk saves. Not in this plan; asked only.                                      | No, keep the camera plate              | None until someone asks for it                          |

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

**v2 (2026-12-16), after the owner's answers.** The kiosk echoes our plate, so the
callback plate is never evidence and the plate-differs refusal, the old "stuck
truck" risk and the old decision B (accept a different plate) fall away. The check
moves to the backend id, and with ANPR sending the id (F11) it becomes an in-memory
compare in the controller (D16, stage 0). The backend lookup becomes an optional
naming step. Look-alike matching leaves the headline. A repeated id across visits is
treated as normal (F14). The id comparison no longer depends on the plate format;
the plate cross-check has its own `digits` rule (F15, Q39).
