# 15. Execution plan: sensor quarantine, observation, queue, outputs

**Status: v3, 2026-12-16. DRAFT for owner approval. Nothing is built.** v3 follows
four plan reviews (v2) and the ANPR owner's answer about its client (below). This
plan executes [14](14-real-world-scenarios.md). Doc 14 says _what_ and _why_. This
file says _in which order_, _what changes_, _how each release is proven_ and _which
edge cases must pass_. Where 14 and 15 differ, **15 wins**. The watchman is
[16](16-watchman.md).

**What changed in v3**

1. **The camera sends the plate once and stops after a `202`** (ANPR owner,
   2026-12-16, read from its code, never seen against the real controller). On
   `409` or `503` it retries every 2 s while the vehicle is at the gate, and stops
   on `400` or `401`. A stored queue of plates already answered `202` would lose a
   truck on every restart. **R2 is redesigned as ordered waiting** (the camera's own
   retries are the line; no stored queue). See R2.
2. **New release W, the watchman** (0.4.8): plain-language hardware alerts. See 16.
3. **`GO` and `EXIT` are spoken** (owner decision), with the side named in the clip.
4. R0 stays default off (owner decision). Operator buttons stay Reset, Skip and
   Call next (owner decision).

Decisions in force (14 §8): D1 reversed for **ordering only** (no stored queue,
see R2), D2 partly reversed (`202.state` is informational), D6 reversed (one order
across both sides), D4 kept (no persistence), D5 kept (no kiosk change in v1). The
relay guard is in 03 §5 and 02 §3.

## 1. Principles for every release

1. **One behaviour change at a time, behind a flag that defaults to the old
   behaviour.** R1 changes one visible thing (LED text is cut at 20, not 30), and
   says so. R0 is default off and is switched on per site by the owner.
2. **Every release is deployable and rollback-able alone.** The config schema is
   strict, so an old image **crash-loops on a key it does not know**. The order is:
   **deploy the image, then add keys.** To roll back: **remove the new keys, then
   roll back the image.** `wb-controller update` prints this when a key is present.
3. **Safety first.** No release opens a boom toward an occupied platform, or calls a
   truck onto a truck that may still be on the bridge, without a named operator
   action. The relay guard (03 §5) is never weakened. The booms are off today and
   the controller **cannot see the boom switch**, so §7.3 is a gate, not a flag.
4. **Hardware scope only.** No business rules, no plate repair, no weight judging.
5. **Strict TypeScript, layering and test rules stay.** New logic is pure and takes
   `Clock`, so tests run in fake time. Nothing in `application` imports
   `infrastructure`.
6. **Nothing is silent.** Every automatic decision that ignores a sensor, drops a
   plate or pauses calls is logged once and shown in the TUI **and** in a status
   field an outside check can poll.
7. **No release is requested while a judge blocker is open.** The owner asks for
   each release (commit, push, tag), as today.

## 2. Release plan

| Rel. | Version | Name                                            | Default behaviour change                             | Flag                            |
| ---- | ------- | ----------------------------------------------- | ---------------------------------------------------- | ------------------------------- |
| R0   | 0.4.7   | Sensor quarantine                               | none (default off), owner enables it                 | `sensors.faultAfterS` (0 = off) |
| W    | 0.4.8   | Watchman (16)                                   | new panel and command, no behaviour                  | `watchman.enabled`              |
| R1   | 0.5.0   | Observe and prepare                             | LED text cut at 20 (was 30)                          | none                            |
| R2   | 0.6.0   | Handover and ordered waiting                    | none until the flag is on (default `http.port` 8000) | `queue.enabled`                 |
| R3   | 0.7.0   | Driver outputs                                  | none until the flag is on                            | `queue.enabled`                 |
| RC0  | 0.8.0   | Reconciliation stage 0 (18)                     | none: records and checks only, no new config key     | none                            |
| RC1  | 0.9.0   | Event file (18 §7.6)                            | none: off by default, writes one file, never blocks  | `ledger.enabled`                |
| RC2  | 0.10.0  | Report command (18 §7.7)                        | none: a command that reads the event file            | `ledger.timeZone` (optional)    |
| RC3  | 0.11.0  | Daily report email (18 §7.8)                    | remove `ledger.report`, then revert the image        | `ledger.report` (optional)      |
| RC4  | 0.12.0  | Read-only page (18 §7.9)                        | remove `ledger.page`, then revert the image          | `ledger.page` (optional)        |
| RC5  | 0.14.0  | Missed / not admitted (18 §7.10)                | revert the image (no config)                         | none                            |
| RC6  | 0.15.0  | Daily email picture (18 §7.11)                  | revert the image (no config)                         | none                            |
| RC7  | 0.16.0  | Picture on the page (18 §7.11)                  | revert the image (no config)                         | none                            |
| RC8  | 0.17.0  | Site day 06:00 to 06:00 (18 §7.11)              | revert the image (no config)                         | none                            |
| CM0  | 0.18.0  | `cycle_phase` events and the `cameras` key (19) | revert the image (remove `cameras` first, if set)    | none                            |
| R4   | n/a     | Commissioning, then booms on                    | by the owner, per site                               | config only                     |

Order of work: **site checks of §6 now (no code), R0, W, R1, then a gate, then R2,
R3.** R2 and R3 share one flag. One flag means one rollback.

**Gate before R2 is enabled anywhere:** (a) the ANPR answer, **received** (see v3
item 1); (b) **one real `202` on wb1** on the running 0.4.x, read in the log: the
camera must send nothing more for that truck, because the answer so far is from
code, not from the site; (c) one week of R1 numbers; (d) the 7.2 walk test; (e)
`sensors.ends` restored to its two entries. If R1 shows the handover and
side-change gates never matter, **R2 is cut back to the handover model only**.

### R0. Sensor quarantine (0.4.7)

**Goal:** a stuck end sensor stops blocking trucks without a config edit, and the
operator is told. Rules are in 14 §3.9.

**Design:** `QuarantineSensors` in **`src/application/quarantine-sensors.ts`** (next
to `metered.ts`). It is pure logic that takes `Clock` and no timers.

- Chain: `Quarantine(Metered(AdamSensors))`. `ports.sensors` is the quarantine, so
  admission, the clear check and the idle monitor see masked values with no change.
  `StatusService` receives the **raw** `Metered` plus the quarantine as `faults`, so
  the TUI can still show the real reading.
- The predicate is a new `coordinator.hasRunningCycle()`: an active cycle whose
  state is not `ADMITTING`. `hasActiveCycle()` is **not** used, because every ANPR
  re-post makes a cycle `ADMITTING` for one read and would restart the clock. A
  closure over the later-built coordinator is passed from `service.ts`.
- Per-end record `{highSinceMs | null, faultySinceMs | null, lowSinceMs | null}`,
  driven by `clock.monotonicMs()` taken **after** each read resolves, ignoring a
  timestamp earlier than the last. Recovery time is `cycle.clearStableMs`, passed in.
- When `faultAfterS` is `0` the decorator is **not constructed**.
- Idle reads come every `idlePollIntervalMs` (5 s). Sub-poll flaps are invisible by
  design.

| Area        | Change                                                                                                                                                                                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code        | `application/quarantine-sensors.ts` (new), `coordinator.hasRunningCycle()`, `service.ts` wiring, `status-service.ts`, `admin-contract` (additive), `tui/guidance.ts` and its event text, `createHarness` takes `faultAfterS`.                                                                                               |
| Status      | Inside `sensors`: `faulty: [{label, sinceMs}]` and `suspect: [{label, highForMs, faultInMs \| null}]`, both `.default([])`. The middle-sensor alert is a `suspect` with `faultInMs: null`. **No `API_VERSION` bump.** `STATUS` in `test/tui/fakes.ts` gains the two fields. `label` is `S1`/`S3` with `LEFT`/`RIGHT`.       |
| TUI         | `platformOf()` excludes masked ends. A permanent banner while an end is masked: `S3 RIGHT masked, high 32 min. Booms must stay off.` Pending note: `S1 high 8 min, masked in 7 min`. Notes sit at `warn`, after the ADAM and relay errors. `EVENT_TEXT` for `sensor_faulty` and `sensor_recovered`. Layout check at 100x30. |
| Config      | `sensorsSchema` (strict): `faultAfterS: z.number().int().default(0).refine(v => v === 0 \|\| v >= 60)`. Cross rule `faultAfterS*1000 >= 3*idlePollIntervalMs`. Also `config.example.json`, `checkconfig.ts`, `test/infrastructure/config.test.ts`, docs 06 and 07.                                                          |
| Version     | `VERSION` in `service.ts`, `package.json`, `test/version.test.ts`.                                                                                                                                                                                                                                                          |
| Tests       | Level C in the harness with `FakeSensors` and `FakeClock`: 900 s runs instantly. One real-service smoke: default key, `sensors.faulty` is `[]`, boot log shows the setting.                                                                                                                                                 |
| Site step   | **R0-S1 (wb2):** restore `sensors.ends` to `[2, 0]`, set `faultAfterS: 900`, restart. After 15 minutes the banner shows and a truck gets `202`.                                                                                                                                                                             |
| Done when   | Group Q passes, R0-S1 passes on wb2.                                                                                                                                                                                                                                                                                        |
| Rollback    | Set `faultAfterS: 0` (still on 0.4.7), or remove the key and then roll back the image.                                                                                                                                                                                                                                      |
| Until 0.4.7 | Remove the stuck index from `sensors.ends` by hand on that site. **Restore it when you enable R0 (R0-S1).**                                                                                                                                                                                                                 |

### W. Watchman (0.4.8)

Full design, message book and 60 negative scenarios: [16](16-watchman.md). It only
watches and tells (never opens a boom, never changes a sensor, never blocks a
truck). It covers, per weighbridge and side: LED, speaker, kiosk, the ADAM and boom
commands, stuck or dead position sensors, trucks turned away with an empty bridge,
and no truck for 3 hours. The message says what is wrong, what it means and what to
do, in short plain words. It reaches the operator through the TUI, the command
`wb-controller watchman` (exit 0, 1 or 2) and `status.watchman`.

| Area      | Change                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Depends   | R0 (reuses the high-since tracking read-only). No queue work.                                                                                              |
| Done when | Group W passes. wb2 shows the stuck-sensor message after 15 minutes. wb1 shows the sign message within 2 minutes of unplugging a sign and clears it after. |
| Open      | Phone or chat alert is **not** in W (16 §8). Quiet hours and time zone need the owner.                                                                     |

### R1. Observe and prepare (0.5.0)

**Built as 0.5.0:** LED cut at 20; `data.reason` accepted and logged; `Timing.p50Ms`;
`first_sensor_high` log (which sensor rose first, and when) and a `sensor_map` boot line;
the log-only `ArrivalLog` (`arrival_first`, `arrival_ended` with posts, wait and retry gap,
`arrival_repeat_after_pass`). Not built, on purpose (YAGNI until R2 needs them): the
separate `handoverMs` phase (the existing `clear` phase is the same time in today's
design, now with p50 and p95), `neverDropped`, and the ignored `queue.*` keys (R2 adds them
with their defaults). Count the week's retry gaps with
`docker logs wb-controller 2>&1 | grep arrival_ended`.

**Goal:** collect the numbers the design guesses at. One visible change only.

| Area      | Change                                                                                                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metrics   | New `Phase` and `CycleObserver` method for `handoverMs` (pass to middle stable low, and to all low). A cycle that never drops the middle is counted as `neverDropped`, so p95 is not biased low. `Timing` gains p50. `weighmentMs`.                            |
| Capture   | After each admitted cycle, record **which end rose first** and the end that was high at admission. Log the `ends` mapping at boot (`ends[0]=LEFT`, `ends[1]=RIGHT`).                                                                                           |
| Shadow    | A pure log-only waiting list fed by every ANPR post (first-seen order, plate, side, gap between retries). It never answers. It logs the retry gap per plate (to confirm the 2 s), how long trucks wait, and any plate seen again within 120 s of its own pass. |
| Contract  | `/vehicle-pass` accepts and logs `data.reason` (add `reason: scalar.optional()`). `status` carries `queue: null`.                                                                                                                                              |
| LED       | `MAX_TEXT` goes from 30 to 20 and `devices.test.ts` is updated. Row 1 plate, row 2 word, plate truncated, never the word. Non-ASCII is sent as `?`. Docs 02, 05, 09 and 13 updated for 20.                                                                     |
| Config    | New keys of 14 §6 are accepted with defaults and **ignored** (`queue.*`, `cycle.handoverS`, `handoverMaxS`, `sideChangeGapS`, `attentionS`, `weightCheckS`).                                                                                                   |
| Tests     | p50 and `neverDropped`. Observation never changes an outcome (the same scripted run with and without the observer is equal). Old and new config both load. Reason logged.                                                                                      |
| Done when | A week of `handoverMs` p50 and p95 per site and the shadow log are available.                                                                                                                                                                                  |

### R2. Handover and ordered waiting (0.6.0), `queue.enabled`

**Built as 0.6.0:** `bridge-gate.ts` (`bridgeFree`), `waiting-list.ts`, `leaving.ts`,
`queue-state.ts` (the list, the `Leaving` poller, alerts, stall); the coordinator's
`decideQueued`, `callNext`, `skipPlate`; `queue` in the admin status; admin routes
`/admin/queue/skip` and `/admin/queue/call-next`; TUI keys `O` and `N`; the 409 `reason`
and `position`; config `queue.*` and `cycle.handoverS`, `handoverMaxS`, `sideChangeGapS`,
`attentionS`, `weightCheckS`. With the flag on the cycle ends at the pass (no
`awaitClear`) and the coordinator watches the handover. `hasActiveCycle()` stays true
while the bridge is being left, so the idle monitor and the device probe stay quiet.
The 8000 default `http.port` landed with it.

**Built as 0.7.0 (R3):** `driver-signs.ts` (the pure `desiredSigns(view)` and the
`DriverSigns` loop, the only LED writer while `queue.enabled`; about 500 ms tick, writes on
change, a failed write is retried after 5 s, an operator text holds 30 s); the coordinator's
`signView()`; `QueueState.beginLeaving` takes the subject (plate, problem); the audio port
gains `stop()` and `AplayAudio` the priority rule; six optional `audio.clips.*` keys;
`bench audio <side> [clip]`; the audible `attentionS` alert (`OPERATOR` again). `STOP` is
written on both signs at start-up (after the relay guard) and on graceful shutdown. With the
flag off nothing changes: the workflow still writes the plate and `MOVE_FORWARD`. The row-2
word is the action; a word-only message (`STOP`, `EXIT`) sits on row 1. Candidate TTS clips
(macOS voices Majed, Lekha, Daniel) are in `assets/audio/`, unlistened: replace them on site
if a voice is poor, then add the keys.

**The camera's behaviour (ANPR owner, 2026-12-16):** plate sent **once**, no repeat
after a `202`. On `409` or `503`: retry every 2 s **while the vehicle is at the gate**,
stop when it leaves. On `400` or `401`: stop at once. Never seen against the real
controller.

**Design consequences.**

1. A stored queue of plates answered `202` is **wrong**. The camera never repeats
   them, so a restart or an expiry would lose the truck for good. The v2 queue (expiry
   by re-post, per-side freeze, `minSightings`, rebuild after restart, `no_show`,
   `callTimeoutS`) is **dropped**.
2. **`409` is the camera's own waiting line.** The controller answers `202` only to
   the plate that is first in line **and** may go now. Everybody else gets `409`, as
   today. New: who is first, and an exact meaning of "the bridge is free" (14 §3.3 to
   §3.10).
3. The controller keeps only **plates that retried in the last `queue.ttlS`**, in
   first-seen order. A truck that leaves stops retrying and drops out. After a restart
   the camera rebuilds the list within about 2 s. A plate gets `202` only **on its own
   post**, which proves the truck is at the gate now, so a ghost head cannot happen.
4. Queue full is `503 queue_full` (the camera retries), never `429` (not in the
   camera's list).
5. A truck that has its `202` but does not drive on ends in the existing
   `position_timeout` (180 s) and Reset. That is the cost of cutting `no_show`.

| Step   | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2a     | `bridgeFree(snapshot, head, history)` pure function returning `{free:true} \| {free:false, reason}`. `PreviousOccupant` and the abort map (14 §3.4). Side mapping from `ends[0]`/`ends[1]`.                                                                                                                                                                                                                                                                                                                                          |
| 2b     | Cycle ends at the pass. A coordinator-owned `Leaving` record, sampled by one poller at `pollIntervalMs`, owns handover timing and shutdown. `AdmissionSnapshot` gains `leaving`, `previousOccupant`, `lastPassSide`, `lastPassAtMs`. Fresh-rise rule for positioned. Idle monitor and device probe gate on running or leaving.                                                                                                                                                                                                       |
| 2c     | `WaitingList` (pure): exact normalised key, first-seen order with an arrival counter, `lastSeen`, expiry after `queue.ttlS`, `queue.max`, `skipBlockS`, `side_conflict`. Placeholder plates keyed `(placeholder, side)`.                                                                                                                                                                                                                                                                                                             |
| 2d     | Admission: `submit()` asks the list. Not first: `409 waiting_turn` with `position`. First but the gate is closed: `409` with the §3.4 reason (`bridge_busy`, `handover`, `side_change`, `middle_high`, `exit_end_high`, `sensors_unknown`, `held`). First and open: `202` now. The slot is reserved **synchronously before the first `await`** and everything is re-checked after each `await`. A failed sensor read gives `503 sensors_unreadable` and the entry stays. The old path and its tests stay for `queue.enabled: false`. |
| 2e     | Alerts: `Bridge not clearing` (`handoverMaxS`), `CHECK WEIGHT` (exit end rises while weighing, or handover over `handoverS + weightCheckS`), the `attentionS` audible alert, and a **STALLED** watchdog (list not empty and no `202` or finish for `queue.stallS`, with the first blocked reason named).                                                                                                                                                                                                                             |
| 2f     | Operator: **Reset** (existing), **Skip** (Reset, drop the head, refuse that plate for `skipBlockS`, because the camera would put it straight back), **Call next** (admit the live head now, for `aborted_present`, `unknown` and a checked stuck state). Typed confirmation as for `F`, a second one if the middle is high.                                                                                                                                                                                                          |
| HTTP   | `202 {cycleId, state}`. `409 {reason, position?}` (additive fields). `503 queue_full`, `shutting_down`, `sensors_unreadable`. `400`, `401`. No `429`. A repeated post of a plate that already has an active cycle returns the same `202` and `cycleId` (a lost `202` reply is safe).                                                                                                                                                                                                                                                 |
| Status | `status.queue`: `waiting: [{plate, side, position, waitingS}]`, `blocked: {reason} \| null`, `stalled: {cause} \| null`. Additive, `.default`, **no `API_VERSION` bump**.                                                                                                                                                                                                                                                                                                                                                            |

**New keys (type, default, rule):** `queue.enabled` (bool, false), `queue.ttlS` (int,
10, ≥ 6: three missed 2 s retries), `queue.max` (int, 20, ≥ 1), `queue.skipBlockS`
(int, 60, ≥ 0), `queue.stallS` (int, 300, ≥ 60), and the `cycle.*` keys of 14 §6
(`handoverS`, `handoverMaxS`, `sideChangeGapS`, `attentionS`, `weightCheckS`).
**Removed from 14 §6:** `queue.callTimeoutS`, `queue.minSightings`. Cross-key rules,
rejected at start with the key path: `handoverS < handoverMaxS`; `queue.enabled`
requires `sensors.ends` of exactly two entries; `queue.ttlS >= 6`.

**Admin routes** (new `ERROR_CODES` and `HTTP_STATUS` entries are compile-forced):

| Route                         | Body                | Errors                                        |
| ----------------------------- | ------------------- | --------------------------------------------- |
| `POST /admin/queue/skip`      | `{plate, side}`     | `stale_entry` 409, `not_allowed_in_state` 409 |
| `POST /admin/queue/call-next` | `{confirm, force?}` | `no_waiting` 409, `not_allowed_in_state` 409  |
| `GET /admin/status`           | existing            | additive `queue`                              |

| Area      | Tests and done-when                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests     | Groups B, C, D, E, F, G, I (rows marked R2). `submit()` and `idle()` stay **unchanged for `queue.enabled: false`**. New helpers `idleAll()` and `reachLeaving()` serve the flag-on suite, and the whole suite runs in both modes. |
| Done when | R2 rows pass with the flag on. The old suite passes with the flag off, **assertions unchanged**. No weighment is ever pushed under A's number for B's weight.                                                                     |
| Rollback  | `queue.enabled: false`, restart.                                                                                                                                                                                                  |

### R3. Driver outputs (0.7.0), `queue.enabled`

| Area      | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LED       | One per-side arbiter is the **only** LED writer. It writes on change. Order: `<plate> GO`, `EXIT`, `<plate> WAIT`, `STOP`, clear. A side shows `<plate> WAIT` for its first live waiting plate. Replaces the writes in `cycle-workflow.ts`, `cycle-coordinator.ts` (release), `operator-service.ts` and `service.start`. Start-up writes `STOP`, which also clears a stale text left by a crash.                                                                                                                                                                                                                                                                                                             |
| Audio     | Six optional clips, **`GO` and `EXIT` are spoken (owner decision, "for now")**: `goLeft`, `goRight`, `kiosk`, `exitLeft`, `exitRight`, `operator`. There is one speaker, so **GO and EXIT are heard by the opposite queue**, which does not wait for lights. Each clip therefore **starts with the side**: "Left side, move forward". One file per clip, Arabic then Hindi then English, under 8 s (`audio.playTimeoutMs` is 10 s). A missing key means silent. Priority `OPERATOR` > `KIOSK` > `EXIT` > `GO`: a lower one arriving while a higher one plays is dropped, never queued late (a new `stop()` in the audio port). Each plays once. `audio.clips.moveForward` stays as the legacy and test clip. |
| Assets    | Text-to-speech, **generic Modern Standard Arabic**, Hindi, English. The owner listens on site before the flag is on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Tests     | Group H. Fake telnet sign records order and text. Fake aplay records the sequence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Done when | Doc 14 S7 prints the exact LED and clip sequence on both signs. A call and a clear racing never leave a stale text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Review    | After the first week on site, count trucks that moved on the **other** side's `GO`. If any did, switch the clip off by removing its key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### R4. Commissioning and enabling

Per site, **wb1 first, then wb2**, checklist §7. The booms stay off until §7.3
passes. A day of watching between each flag.

## 3. Edge-case catalogue

Levels: **U** unit, **C** coordinator in the harness with fake clock, **I** service
with real sockets and the system clock (short cases only), **E** TUI e2e, **S** site
step. **P** positive, **N** negative or hostile. **Rel** is the release that makes
the row pass. The rule behind each group is the doc 14 section in its heading.
Rows marked **risk** are not tests: they are written-down residual risks that the
site checks of §6 or §7 watch.

### Group Q. Sensor quarantine (14 §3.9, R0)

| ID    | Situation                                                       | Expected                                                                       | Lvl | Rel |
| ----- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ | --- | --- |
| Q-P1  | End high 900 s, no cycle                                        | Marked faulty once, read as `low`, `sensor_faulty` logged once, banner shown   | C   | R0  |
| Q-P2  | Faulty end reads low, then low again `clearStableMs` later      | `sensor_recovered`, raw reads again                                            | U   | R0  |
| Q-P3  | Both ends faulty                                                | Middle alone decides, warning logged                                           | C   | R0  |
| Q-P4  | Truck on an end for 600 s during a running cycle                | Clock never starts, pending clock cleared                                      | C   | R0  |
| Q-P5  | Stuck end, a truck runs a full cycle                            | Admission, positioned and clear all work (masked during the cycle too)         | C   | R0  |
| Q-P6  | `faultAfterS: 0`                                                | Decorator not built, raw reads                                                 | U   | R0  |
| Q-P7  | Stuck end and the ANPR re-posts every 3 s                       | Still faulty at 900 s (`ADMITTING` does not stop the clock)                    | C   | R0  |
| Q-P8  | Pending phase                                                   | Status `suspect` shows `highForMs` and `faultInMs`                             | C   | R0  |
| Q-N1  | ADAM offline (all `unknown`) 20 min                             | Never faulty, never `low`, clock reset                                         | U   | R0  |
| Q-N2  | Faulty end then ADAM `unknown`                                  | Reads `unknown`, not `low`                                                     | U   | R0  |
| Q-N3  | High 14 min 59 s, one low read, high again                      | Clock restarted, not faulty                                                    | U   | R0  |
| Q-N4  | Middle high 900 s, no cycle                                     | `suspect` with `faultInMs: null`, not masked, no 409 flood in the log          | C,E | R0  |
| Q-N5  | One low read after faulty, then high                            | Stays faulty                                                                   | U   | R0  |
| Q-N6  | Wall clock jumps (NTP)                                          | Monotonic time used, no change                                                 | U   | R0  |
| Q-N7  | Restart with the sensor stuck                                   | Clock restarts, TUI says `masked in Y`                                         | C   | R0  |
| Q-N8  | Flapping sensor, one low read per 5 min                         | Never faulty (any low resets)                                                  | U   | R0  |
| Q-N9  | Old status without `faulty` or `suspect`                        | `.default([])`, no crash                                                       | U   | R0  |
| Q-N10 | `faultAfterS: 30`, or `faultAfterS*1000 < 3*idlePollIntervalMs` | Rejected at start with the key path                                            | U   | R0  |
| Q-N11 | A cycle starts at minute 14:59                                  | Pending clock cleared, a fresh 15 minutes needed                               | C   | R0  |
| Q-N12 | End sticks right after a pass (`Leaving`)                       | The clock starts (Leaving is not running)                                      | C   | R2  |
| Q-N13 | Real truck parked on an end 20 min while idle                   | Masked (accepted trade while booms are off). **risk**, see 7.3                 | n/a | R0  |
| Q-N14 | Masked end, truck seen only on that end                         | Treated as absent in late-pass and `vehicle_left` checks. Documented, **risk** | n/a | R0  |
| Q-N15 | Middle stuck low                                                | `position_timeout`, calls paused, no repeated calls                            | C   | R2  |

### Group B. ANPR intake and ordered waiting (R2)

| ID    | Situation                                                                     | Expected                                                                                           | Lvl | Rel |
| ----- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --- | --- |
| B-P1  | First plate, bridge free and gate open                                        | `202` at once, `cycleId` minted, as today                                                          | C,I | R2  |
| B-P2  | Plate arrives while the bridge is busy                                        | `409 bridge_busy` with `position`, entry created                                                   | C   | R2  |
| B-P3  | The same plate retries every 2 s                                              | One entry, `lastSeen` refreshed, one info line per minute                                          | C   | R2  |
| B-P4  | A then B waiting, bridge frees                                                | A's next retry gets `202`. B's next retry gets `409 waiting_turn`, position 1                      | C   | R2  |
| B-P5  | LEFT and RIGHT interleaved                                                    | Strict first-seen order, an arrival counter breaks a tie                                           | C   | R2  |
| B-P6  | Lower case or spaces                                                          | Normalised to the existing key, one entry                                                          | U   | R2  |
| B-P7  | One placeholder plate per side                                                | Two entries, never merged                                                                          | C   | R2  |
| B-P8  | The first in line drives away and stops retrying                              | Entry expires after `queue.ttlS`. The next plate gets `202` at its next retry                      | C   | R2  |
| B-P9  | The `202` reply is lost and the camera posts the same plate again             | Same `202` and the same `cycleId`, no second cycle                                                 | C,I | R2  |
| B-N1  | Bad body, bad `side`, plate over 30 characters                                | `400`, nothing kept (the camera stops, by its own rule)                                            | I   | R2  |
| B-N2  | Wrong or missing token                                                        | `401`                                                                                              | I   | R2  |
| B-N3  | List at `queue.max`                                                           | `503 queue_full`. Nothing is lost, the camera retries. Counted                                     | C   | R2  |
| B-N4  | Placeholder retried for 10 min                                                | One entry per side, no growth                                                                      | C   | R2  |
| B-N5  | Same real plate on the other side while waiting or active                     | Existing entry, `side_conflict` logged once                                                        | C   | R2  |
| B-N6  | One camera dead for 5 min, the other posting                                  | Only the silent side's entries expire. The other side is unaffected                                | C   | R2  |
| B-N7  | `7O52` and `7052`                                                             | Two entries. No look-alike merging                                                                 | C   | R2  |
| B-N8  | 100 posts per second for 10 s                                                 | Past the cap `503`, log not flooded, heap growth under 50 MB, p99 under 50 ms                      | C,I | R2  |
| B-N9  | Two simultaneous posts of the same new plate                                  | One entry                                                                                          | C   | R2  |
| B-N10 | Post during hold, relay unsafe, emergency                                     | `409` with the reason, never `202`                                                                 | C   | R2  |
| B-N11 | Post during shutdown                                                          | `503 shutting_down`                                                                                | I   | R2  |
| B-N12 | Restart with 4 waiting                                                        | List empty, rebuilt by the camera's retries within about 2 s, order may change and the TUI says so | I   | R2  |
| B-N13 | **After a `202` the camera never posts that plate again**                     | The cycle runs to its end with no further post. Nothing waits for a repeat                         | C   | R2  |
| B-N14 | Misread plate for a real truck                                                | Runs under the wrong number, as today. Not detectable. **risk**                                    | S   | R2  |
| B-N15 | One old plate arrives late and is first and the gate is open                  | `202`, the truck is not there, `position_timeout` at 180 s, Reset. **risk**                        | C   | R2  |
| B-N16 | Two HTTP retries of one post 100 ms apart                                     | One entry                                                                                          | C   | R2  |
| B-N17 | `queue.enabled: false`                                                        | Old contract, old suite unchanged                                                                  | C,I | R2  |
| B-N18 | A plate retried for 60 s while the bridge is empty and an end sensor is stuck | `409 exit_end_high` or `pad_occupied`, watchman M6 or M9 (16)                                      | C   | W   |

### Group C. Gate and ordering (14 §3.3, §3.4, R2)

| ID    | Situation                                                      | Expected                                                                                                                                | Lvl | Rel |
| ----- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --- | --- |
| C-P1  | Idle bridge, first in line posts                               | `202` when the middle is stable low and the other end is low                                                                            | C   | R2  |
| C-P2  | Own entry end high, middle low                                 | `202` (the own entry end is ignored while `high`)                                                                                       | C   | R2  |
| C-P3  | A passed, B same side posts                                    | `202` at the later of `bridgeFree` and `handoverS` after the pass. Before that `409 handover`                                           | C   | R2  |
| C-P4  | A passed from LEFT, B from RIGHT                               | Also B's entry end low once since the pass, and `sideChangeGapS` after the middle went low. Before that `409 side_change`               | C   | R2  |
| C-P5  | A leaves in 20 s                                               | B at `handoverS` (15 s) or `bridgeFree`, whichever is later                                                                             | C   | R2  |
| C-N1  | Exit end high                                                  | `409 exit_end_high`                                                                                                                     | C   | R2  |
| C-N2  | Middle high                                                    | `409 middle_high`                                                                                                                       | C   | R2  |
| C-N3  | Any sensor `unknown`, including the own entry end              | `409 sensors_unknown`                                                                                                                   | C   | R2  |
| C-N4  | Low, then a blip high inside the stable window                 | Window restarts                                                                                                                         | C   | R2  |
| C-N5  | `queue.enabled` and `sensors.ends` not exactly two entries     | **Service refuses to boot**, key path named                                                                                             | U   | R2  |
| C-N6  | `ends` wired the wrong way round                               | Not detectable in software. Proven by 7.2                                                                                               | S   | R4  |
| C-N7  | A aborted, the truck is still on the bridge                    | No `202` until `bridgeFree` or Call next                                                                                                | C   | R2  |
| C-N8  | Operator Reset with a truck on the bridge                      | Same                                                                                                                                    | C   | R2  |
| C-N9  | Restart with a truck on the bridge                             | Occupant `unknown`. No `202` until free or Call next                                                                                    | I   | R2  |
| C-N10 | Plate is not first in line                                     | `409 waiting_turn` with its `position`, even if the bridge is free                                                                      | C   | R2  |
| C-N11 | Shutdown or emergency during admission                         | No cycle starts, slot released, occupant `unknown` after the macro                                                                      | C   | R2  |
| C-N12 | Two eligible plates post in the same instant                   | Exactly one `202`. The other gets `409`                                                                                                 | C   | R2  |
| C-N13 | The sensor read during admission throws                        | `503 sensors_unreadable`, the entry stays, the camera retries                                                                           | C   | R2  |
| C-N14 | Middle never drops after A's pass for `handoverMaxS`           | `Bridge not clearing` alert, no automatic change                                                                                        | C,E | R2  |
| C-N15 | Hold set                                                       | `409 held`                                                                                                                              | C   | R2  |
| C-N16 | After a side change B's entry end never reads low              | `409 side_change`, alert, Call next is the way out                                                                                      | C   | R2  |
| C-N17 | Opposite waiting truck on the head's exit end                  | `409 exit_end_high`, STALLED after `queue.stallS`. At `faultAfterS` the end is masked and **the head-on guard is lost** (**risk**, 7.3) | C   | R2  |
| C-N18 | Bridge occupied, nobody waiting                                | No cycle, no relay                                                                                                                      | C   | R2  |
| C-N19 | The first in line has not retried for longer than `queue.ttlS` | It drops out. The next live plate is first                                                                                              | C   | R2  |

### Group D. Positioning (14 §3.5, R2)

| ID    | Situation                                          | Expected                                                                                                | Lvl | Rel |
| ----- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --- | --- |
| D-P1  | Truck with `202` drives on, middle stable 5 s      | Positioned, push to kiosk                                                                               | C   | R2  |
| D-P2  | Long trailer, middle flaps then stable             | Positioned only after `positionStableMs` of continuous high                                             | C   | R2  |
| D-N1  | Truck has its `202` and never drives on            | `position_timeout` at 180 s, abort, calls paused, Reset. **risk** (no `no_show`)                        | C   | R2  |
| D-N2  | Truck waits on its own entry end and never moves   | Same as D-N1                                                                                            | C   | R2  |
| D-N3  | B is already high on the middle when it posts      | `409 middle_high`. Never a `202`                                                                        | C   | R2  |
| D-N4  | Middle stays high from A to B with no gap          | No `202`, `Bridge not clearing`                                                                         | C   | R2  |
| D-N5  | Truck stops half on the bridge                     | `position_timeout`, abort, calls paused                                                                 | C   | R2  |
| D-N6  | Truck reverses off before positioned               | `vehicle_left`, occupant `none`                                                                         | C   | R2  |
| D-N7  | Another plate reaches the camera after the `202`   | `409 waiting_turn`. TUI shows `camera last saw X`. No alert                                             | C   | R2  |
| D-N8  | Third truck on an end sensor behind the called one | Ignored (own entry end)                                                                                 | C   | R2  |
| D-N9  | Wrong truck stops on the bridge                    | Not detectable. Operator sees `Bridge holds X`, uses Skip. R1 records the first end that rose. **risk** | S   | R2  |
| D-N10 | Exit end rises while a truck is being weighed      | `CHECK WEIGHT` and operator alert                                                                       | C   | R2  |

### Group E. Kiosk and weighment (14 §3.8, §3.7, R2)

| ID    | Situation                                                   | Expected                                                                                        | Lvl | Rel |
| ----- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --- | --- |
| E-P1  | Push ok, pass with the right `cycleId`                      | Cycle finishes, `EXIT`, exit pulse                                                              | C,I | R2  |
| E-P2  | Pass **without** `cycleId`, number matches the active cycle | Accepted (the v1 kiosk does not echo the id)                                                    | C   | R2  |
| E-P3  | Same plate runs twice inside 900 s, pass without id         | The match is number plus the latest unreleased cycle, no mix-up                                 | C   | R2  |
| E-N1  | Kiosk refuses the push twice then accepts                   | Existing retry, cycle continues                                                                 | C   | R2  |
| E-N2  | Kiosk unreachable on all attempts                           | Abort `kiosk_unreachable`, calls paused, alert                                                  | C   | R2  |
| E-N3  | Pass with a mismatching `cycleId`                           | `409`, cycle not released, TUI shows who answered                                               | C   | R2  |
| E-N4  | Pass for another plate, no `cycleId`                        | `409`                                                                                           | C   | R2  |
| E-N5  | Duplicate pass                                              | `409`, no effect                                                                                | C   | R2  |
| E-N6  | Pass before positioned                                      | `409`                                                                                           | C   | R2  |
| E-N7  | `vehicle failed`                                            | Abort `weighment_failed`, calls paused, alert, `reason` logged if present                       | C   | R2  |
| E-N8  | No pass in 300 s                                            | Abort `weighment_timeout`, calls paused, alert                                                  | C   | R2  |
| E-N9  | Late pass after an abort while the next call is running     | **Logged and recorded only.** No relay pulse while another cycle or call holds the slot         | C   | R2  |
| E-N10 | Late pass for a skipped entry                               | Logged, no queue effect                                                                         | C   | R2  |
| E-N11 | Kiosk replies in 4 s (`kiosk.timeoutMs` is 5000)            | No abort                                                                                        | I   | R2  |
| E-N12 | Kiosk probe fails                                           | **No gate.** TUI says `Kiosk not answering`. A call still goes out                              | C   | R2  |
| E-N13 | `vehicle failed` with no active cycle                       | `409`, logged                                                                                   | C   | R2  |
| E-N14 | Restart during a weighment, the pass arrives                | Existing exit-only cycle (03 §7 rule 5) if the match holds, else `409` and Reset then Call next | C   | R2  |
| E-N15 | Slip printed, driver takes it and the pass never arrives    | `weighment_timeout` at 300 s. **risk**: the weight exists at the kiosk, the operator uses it    | S   | R2  |

### Group F. Handover and leaving (14 §3.7, R2)

| ID   | Situation                               | Expected                                                                                                     | Lvl | Rel |
| ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --- | --- |
| F-P1 | A leaves in 20 s                        | `handoverMs` recorded, B at `max(bridgeFree, handoverS)`                                                     | C   | R2  |
| F-P2 | A leaves in 110 s                       | `CHECK WEIGHT` shown (over `handoverS + weightCheckS`), B at `bridgeFree`                                    | C   | R2  |
| F-N1 | Trailer gap: middle low 1 s mid-vehicle | Not stable, no call                                                                                          | C   | R2  |
| F-N2 | A sits on the bridge after the slip     | `Bridge not clearing` at `handoverMaxS`, no auto call                                                        | C   | R2  |
| F-N3 | Exit relay fails at the pass            | Cycle aborts `exit_barrier_fault` as in 03 §4 step 5 and 07 §2, relay forced off, occupant `aborted_present` | C,I | R2  |
| F-N4 | A's plate posted right after the pass   | Becomes a normal new entry. R1 counted such cases. No guard                                                  | C   | R2  |
| F-N5 | Operator Call next with the middle high | Second confirmation, logged. A's late pass is still recorded                                                 | C,E | R2  |
| F-N6 | Bumper to bumper through the sensor gap | Not detectable. `CHECK WEIGHT` and the kiosk weight are the only checks. **risk**                            | S   | R2  |

### Group G. Bidirectional bridge (14 §3.10, R2)

| ID   | Situation                                                        | Expected                                                                          | Lvl | Rel |
| ---- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- | --- | --- |
| G-P1 | LEFT, then RIGHT                                                 | The side-change gate of C-P4 applies. Exit end of the LEFT truck is the right end | C   | R2  |
| G-P2 | RIGHT, then LEFT                                                 | Mirror of G-P1                                                                    | C   | R2  |
| G-P3 | Alternating L, R, L, R, each waiting                             | Strict FIFO, each change pays the gate                                            | C   | R2  |
| G-N1 | Both heads arrive in the same second                             | A sequence counter at the controller decides                                      | C   | R2  |
| G-N2 | 10 LEFT trucks queue, 1 RIGHT behind them                        | RIGHT waits its turn. The TUI shows its position                                  | C   | R2  |
| G-N3 | One camera down                                                  | The other side is unaffected                                                      | C   | R2  |
| G-N4 | Same plate on both cameras                                       | One entry, `side_conflict`                                                        | C   | R2  |
| G-N5 | Exit-side sign unreachable                                       | Best effort, warning, TUI alert, never blocks the cycle                           | I   | R3  |
| G-N6 | Shared boom: exit pulse for LEFT lets the waiting RIGHT truck in | Not solved by the call gate. **risk**, design gate of 7.3                         | S   | R4  |

### Group H. LED and speaker (14 §5, R3)

| ID    | Situation                                     | Expected                                                                                                                                                      | Lvl | Rel |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --- |
| H-P1  | Full cycle                                    | Sign and speaker sequence: `<plate> GO` and spoken GO for that side, `<plate> KIOSK` and spoken `KIOSK`, `EXIT` and spoken EXIT on the exit side, then `STOP` | I   | R3  |
| H-P2  | Clip content                                  | Side named first, then Arabic, Hindi, English, once, under 8 s                                                                                                | I,S | R3  |
| H-P3  | Unreadable plate                              | Row 1 shows the word only, no `?` flood                                                                                                                       | U   | R3  |
| H-P4  | A waiting plate                               | Its side shows `<plate> WAIT`                                                                                                                                 | C   | R3  |
| H-N1  | A GO and a clear race                         | One writer, last state wins                                                                                                                                   | C   | R3  |
| H-N2  | Plate over 20 characters or non-ASCII         | Plate truncated, word kept, `?` for non-ASCII, no crash                                                                                                       | U   | R1  |
| H-N3  | Audio device missing                          | `audio_failed` logged, cycle continues, watchman M2                                                                                                           | I   | R3  |
| H-N4  | Clip key or file missing                      | Silent for that clip, warning at boot                                                                                                                         | U   | R3  |
| H-N5  | `OPERATOR` while `KIOSK` plays                | `OPERATOR` pre-empts, never dropped                                                                                                                           | C   | R3  |
| H-N6  | Crash with `GO` on the sign                   | Start-up writes `STOP`                                                                                                                                        | I   | R3  |
| H-N7  | Sign hangs up mid-write                       | Existing telnet handling (no retry), warning, never blocks                                                                                                    | I   | R3  |
| H-N8  | Same text written 20 times                    | Written once                                                                                                                                                  | C   | R3  |
| H-N9  | A `202` is abandoned (hold, shutdown, Skip)   | The sign returns to `STOP`, no stale `GO`                                                                                                                     | C   | R3  |
| H-N10 | Pause, print failure                          | `<plate> WAIT` and spoken `OPERATOR`                                                                                                                          | C   | R3  |
| H-N11 | The `attentionS` audible alert                | Plays once per abort                                                                                                                                          | C   | R2  |
| H-N12 | GO for LEFT is heard by the RIGHT queue       | The clip names the side. A driver may still move. **risk**, counted in the first week (R3 Review)                                                             | S   | R3  |
| H-N13 | A lower clip arrives while a higher one plays | Dropped, never played late                                                                                                                                    | C   | R3  |
| H-N14 | A clip longer than `audio.playTimeoutMs`      | Cut at the timeout, `audio_failed` logged, cycle continues                                                                                                    | I   | R3  |

### Group I. Operator (14 §7, R2)

| ID   | Situation                                     | Expected                                                                    | Lvl | Rel |
| ---- | --------------------------------------------- | --------------------------------------------------------------------------- | --- | --- |
| I-P1 | Reset an active cycle                         | Existing behaviour. The next `202` needs `bridgeFree` or Call next          | C,E | R2  |
| I-P2 | Skip the first plate                          | Reset, entry dropped, plate refused for `skipBlockS`, next plate considered | C,E | R2  |
| I-P3 | Call next from `unknown` or `aborted_present` | Live head admitted after typed confirmation                                 | C,E | R2  |
| I-N1 | Skip a plate that is not waiting              | `stale_entry`, nothing changes                                              | C   | R2  |
| I-N2 | Call next while a cycle runs                  | `not_allowed_in_state`                                                      | C   | R2  |
| I-N3 | Wrong typed confirmation                      | Cancelled, no effect                                                        | E   | R2  |
| I-N4 | Operator action during shutdown               | `503`                                                                       | C   | R2  |
| I-N5 | Every action                                  | One log line with time and reason                                           | C   | R2  |
| I-N6 | Call next with the middle high                | Second confirmation. The cycle then waits for a fresh rise                  | C,E | R2  |
| I-N7 | Waiting pane at 100x30                        | Fits, no overlap                                                            | E   | R2  |
| I-N8 | Call next and nobody is waiting               | `no_waiting`                                                                | C   | R2  |
| I-N9 | A skipped plate keeps retrying                | Stays refused until `skipBlockS` ends, then enters at the back              | C   | R2  |

### Group K. Platform, config and release

| ID   | Situation                                                                                                                       | Expected                                                                                                                 | Lvl | Rel |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --- | --- |
| K-P1 | Old `config.json` on a new image                                                                                                | Loads, every new key defaulted                                                                                           | U   | R0  |
| K-P2 | New key on the old image                                                                                                        | The old image refuses at boot and names the key. Procedure in §1 principle 2                                             | S   | R0  |
| K-N1 | `recentVehicleWindowS`, `cooldownAfterReleaseS` present                                                                         | Honoured while `queue.enabled` is false, ignored with a boot warning when true                                           | U   | R2  |
| K-N2 | Invalid relations (`handoverS >= handoverMaxS`, `queue.ttlS < 6`, `queue.max < 1`, `queue.enabled` with `ends` not two entries) | Rejected at start with the key path                                                                                      | U   | R2  |
| K-N3 | Auto-update fires with a running cycle, `Leaving` or a non-empty queue                                                          | Update waits for no running cycle and no leaving. The waiting list is rebuilt from the camera's 2-second retries, logged | S   | R2  |
| K-N4 | Log volume at 5 posts per second                                                                                                | Re-posts at debug, bounded                                                                                               | C   | R2  |
| K-N5 | Flag on and a regression                                                                                                        | `queue.enabled: false`, restart                                                                                          | S   | R2  |
| K-N6 | Memory over 24 h with a full waiting list                                                                                       | Queue, reject log and late-pass memory capped (queue 20, late-pass 100, reject log 1000)                                 | C   | R2  |
| K-N7 | Two controllers on one bridge                                                                                                   | Out of scope, documented                                                                                                 | n/a | n/a |
| K-N8 | `signals`-related keys with `queue.enabled: false`                                                                              | The old LED and audio path runs unchanged                                                                                | C   | R3  |

### Group S. Safety with the booms ON (R4, risk register as well as site steps)

Rows S-1 and S-2 are stated for the **automatic** paths. Call next, a late pass and
the emergency macro are operator actions and can open a boom by design.

| ID  | Situation                                                            | Expected                                                                                                           | Lvl |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --- |
| S-1 | The automatic entry boom opens only after `bridgeFree` for that head | Verified with a truck and with a safe test object                                                                  | S   |
| S-2 | The automatic exit boom opens only at the pass                       | Verified. The shared boom lets the opposite queue in (G-N6), residual risk and a **stop line** on site             | S   |
| S-3 | Relay guard: ADAM drops mid-pulse                                    | Relay forced off, abort, alert                                                                                     | I,S |
| S-4 | Truck truly parked on an end, quarantine **on**                      | Not allowed with booms on. `faultAfterS: 0` is part of 7.3                                                         | S   |
| S-5 | Opposite-side trucks, `ends` order proven                            | No head-on in a 10-truck alternating test                                                                          | S   |
| S-6 | Emergency stop and power loss                                        | Doc 02 §3 says the coil stays energised after a power cut. **Verify what the boom does on site** and write it down | S   |

### Group W. Watchman (W, 0.4.8)

The 60 negative scenarios (signs, speakers, kiosk, ADAM, booms, position sensors,
no vehicle, the watchman itself) are in [16 §10](16-watchman.md), rows W-1 to W-71.
Level, expected message and release are listed there. Group W gates release W.

## 4. Order of work inside a release

1. Write the failing tests for the release's groups first.
2. Implement the smallest change. Pure logic first, adapters last.
3. `npm run lint`, `npm run typecheck`, `npm test`, the e2e suite, `docker build`.
4. Update only the docs the release touches (§8).
5. Run the judges (§5), fix accepted findings, then ask the owner for the release.

## 5. Judge protocol

Every release is judged **before it is requested** by independent reviewers who did
not write it: design, implementation readiness, structural consistency, zoom-out
(operator, driver, site owner), codebase fit. Findings are ranked, accepted or
rejected in writing, and accepted ones are fixed first. A release with an open
blocker is not requested. This plan itself was judged by four of these.

## 6. Site checks (no code, can start now)

| Check                                                       | How                                                                                                                                |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| The camera re-posts every queued truck, not only the first  | One week of ANPR logs: posts per plate, gaps over 60 s, night and rain. **Recorded under 409. Only the retry gap of 2 s is shown** |
| What the ANPR client does on `202`                          | **Answered 2026-12-16 from the camera's code: sends once and stops. Prove it with one real `202` on wb1**                          |
| What `handoverMs` really is                                 | R1 metrics for a week                                                                                                              |
| Whether a waiting truck raises an end sensor                | Walk a truck to the edge, read the TUI. Overlay sensor traces on CCTV for about 20 cycles                                          |
| Which sensor is LEFT and which RIGHT (`ends[0]`, `ends[1]`) | 7.2                                                                                                                                |
| The text is readable at the cab                             | `wb-controller bench led left "7052 GO"` and `"STOP"`, read from 20 m back                                                         |
| Drivers obey the signs                                      | Watch one day and one night shift. Count trucks that move before `GO`. Ask 10 drivers what they understood                         |

## 7. Commissioning checklist

**7.1 Before any flag:** the gate of §2 passed, LED readable at 20 m, the clips heard
on site.
**7.2 Proof of the `ends` order:** with the truck at the **left** edge (the side of
`led.left` and `bench led left`) only `ends[0]` may read high, at the right edge only
`ends[1]`. A LEFT truck's exit end must then be the right one. Written in the
controller log by the engineer.
**7.3 Before the booms are switched on (a gate, not a flag):**

1. A **written design review** of the shared exit boom: what keeps the opposite
   queue out while an exit boom is open (the call gate does not).
2. `sensors.faultAfterS: 0` on that site, and the stuck sensor repaired. If it
   cannot be repaired, the owner decides on an **operator-confirmed mask**, never a
   timer.
3. S-1 to S-6 pass. S-6 is written down.
4. The operator knows Call next, Skip and Reset.

**7.4 Per flag, wb1 then wb2:** switch on, run 10 trucks watched by an engineer,
check the queue pane and the log, one day of observation, then the next.

## 8. Docs updated per release

| Release | Docs                                                                                                                                                                                                                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R0      | 02 (sensors), 04 §8 and 13 §3 ("runtime ignoring of a sensor" is now built), 06 (key), 07 §3 and 11 Q10 (the `sensors.ends` edit becomes the fallback), 13 (banner)                                                                                                                     |
| R1      | 02, 05 (`data.reason`, 20 characters), 06, 09, 13 (Performance, 20), 12                                                                                                                                                                                                                 |
| R2      | README, 01 (§3, §4, §8 criterion 1, D1, D2, D6), 03 (§1 enums, §2, §4 to §8, §7 `lastAbort`), 04, 05, 06 (`sideChangeGapS` may be 0, `queue.*`), 07, 08 (flag rollback), 09 (scenarios), 10, 11 (Q20 on), 13 (keys, queue pane, `status.queue`, `API_VERSION`, error codes), the drawio |
| W       | 02, 06, 07, 11, 13 (panel, command, `status.watchman`), README, 16                                                                                                                                                                                                                      |
| R3      | 02 (§4, §5), 03 §4 (messages), 06 (clips: six keys), 08 (assets), 13                                                                                                                                                                                                                    |

## 9. Owner tasks (outside the code)

1. Approve this plan (R0, W, R1, then the gate, R2, R3).
2. Answer 16 §8: phone or chat alert, site hours and time zone.
3. Enable `faultAfterS` on wb2 and restore `ends` to two entries (R0-S1).
4. Let one real truck through wb1 on the running version so the `202` can be read in the
   log (gate item b).
5. Listen to the generated clips on site and say if a word is wrong. Count trucks that
   move on the wrong side's `GO`.
6. Do the end-sensor walk test of 7.2 (nobody else can).
7. Decide when the booms are switched on (after 7.3).

## 10. What is not in this plan

A persistent queue, a second controller, plate repair, weight judging, edit or
remove or Release by hand, a kiosk-down gate, a revisit guard, look-alike plate
matching, automatic re-queue at the head, kiosk changes (`data.reason` is optional
later), Urdu clips, a stored queue of answered plates, `no_show`, a phone alert (16 §8), same-side batching, a platform-facing
camera, a wrong-direction push block (data first, R1), persisted quarantine state
and automatic middle-sensor masking.
