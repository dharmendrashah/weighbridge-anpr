# 03 — Cycle Flow

Diagrams: draw.io page 3 (admission), page 4 (flow), page 5 (states),
page 6 (sequence).

This file is the single source of truth for **order, timers and abort
reasons**. Other files link here.

## 1. The model

- There is one slot, `activeCycle`. Empty = free. Set = busy. That is the lock.
- Node.js runs JavaScript on one thread. The check-and-set on `activeCycle`
  contains no `await`, so two simultaneous requests cannot both win.
- A cycle is one linear `async` function. It reads top to bottom like the
  steps in section 4. There is no state-machine library. A `state` field
  exists only so logs and tests can say where a cycle is.
- **All durations use the monotonic clock** (`Clock.monotonicMs()`). That
  covers every timeout, the cooldown, the recent-vehicle window and the
  stable-condition timers. Wall-clock time (`Clock.wallIso()`) is only for log
  timestamps. An NTP jump must never change behaviour.

### Enums (exact, used by code, logs and tests)

`CycleState`: `ADMITTING`, `OPENING_ENTRY`, `AWAITING_POSITION`,
`SENDING_TO_KIOSK`, `AWAITING_WEIGHMENT`, `OPENING_EXIT`, `AWAITING_CLEAR`,
`COMPLETED`, `ABORTED`. The last two are terminal: the lock is freed at the
same instant. "Free" is not a state, it is `activeCycle = null`.

`AbortReason`: `entry_barrier_fault`, `position_timeout`, `vehicle_left`,
`kiosk_unreachable`, `weighment_failed`, `weighment_timeout`,
`exit_barrier_fault`, `internal_error`, `shutdown`, `operator_reset`
([13](13-operator-tui.md)).

`RejectReason` (internal, log only, never sent to ANPR): `admitting`, `busy`,
`side_mismatch`, `relay_unsafe`, `cooldown`, `recent`, `pad_occupied`,
`sensors_unknown`, `held` ([13](13-operator-tui.md)).

## 2. Admission: `POST /api/v1/vehicles`

Checks run in this order. The first failing check decides.

| #   | Check                                                                                                                                                                  | Result                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 0   | Process is shutting down                                                                                                                                               | `503`                                |
| 1   | Bearer token valid (done in an `onRequest` hook, before the body is parsed)                                                                                            | else `401`                           |
| 2   | Body valid (`vehicleNumber` non-empty, `side` is `LEFT` or `RIGHT`)                                                                                                    | else `400`                           |
| 3   | There is an active cycle                                                                                                                                               | see the sub-table below              |
| 3b  | An operator has put admissions on **hold** ([13](13-operator-tui.md)). Reached only with no active cycle, so an idempotent `202` and a late pass still work while held | else `409` (`held`)                  |
| 4   | `BarrierController.isSafe()`: no coil is possibly still energised (always false until the boot reset has succeeded, see §5)                                            | else `409` (`relay_unsafe`)          |
| 5   | `cycle.cooldownAfterReleaseS` has passed since `lastReleaseAt`                                                                                                         | else `409` (`cooldown`)              |
| 6   | The number is not a placeholder **and** not in the recent-vehicles window (`cycle.recentVehicleWindowS`)                                                               | else `409` (`recent`)                |
| 7   | **Reserve the lock** (synchronous, state `ADMITTING`), then run the admission sensor check (below)                                                                     | fail: release the reservation, `409` |
| 8   | Respond `202 {cycleId}` and start the cycle in the background                                                                                                          | —                                    |

Check 3 in detail (an active cycle exists):

| Active cycle state | Request                                                              | Result                                                              |
| ------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `ADMITTING`        | anything                                                             | `409` (`admitting`). Never `202`: the cycle might still be rejected |
| any later state    | same normalised number, same `side`, number is **not** a placeholder | `202` with the same `cycleId` (idempotent retry)                    |
| any later state    | same number, other `side`                                            | `409` (`side_mismatch`), warn log                                   |
| any later state    | different number, or a placeholder number                            | `409` (`busy`)                                                      |

**Admission sensor check** (inside check 7):

- Read the sensors repeatedly, one attempt per read (no retry loop, so a
  down ADAM cannot stall admission), one read every `sensors.pollIntervalMs`.
- **Every** enabled sensor must read `low` in every sample for
  `cycle.admissionClearMs`. A single `high` or `unknown` sample rejects at
  once: `pad_occupied` or `sensors_unknown`.
- The worst-case duration is `cycle.admissionClearMs + adam.timeoutMs`
  (default about 3 s), so there is no separate deadline. ANPR must use an HTTP
  client timeout of **at least 8 s** ([05 §2](05-api-contracts.md)).
- A rejection releases the reservation but **does not** touch `lastReleaseAt`.
  Only the release of a real cycle writes it. Otherwise each ANPR retry would
  restart the cooldown.

Why the order matters:

- Check 3 comes first so a lost `202`, followed by an ANPR retry, does not look
  like a second vehicle. An `ADMITTING` cycle never gets the idempotent `202`,
  because a retry could be told "accepted" for a cycle that is then rejected.
- Check 7 reserves the lock _before_ the async sensor read. Otherwise two
  requests could both pass the sensor check.
- The `409` body never says why. The reason goes to the log. ANPR only needs to
  know "not now" (D2).
- Placeholder numbers (`cycle.placeholderNumbers`, default `["0"]`, which is
  what ANPR's default `0000` normalises to) are different vehicles that share a
  string. They skip the recent window, and while a cycle is active they get
  `409`, never the idempotent `202`.

Checks 5 and 6 are small, cheap guards carried over from the reference. They
stop the same truck, still in ANPR's view after its cycle, from starting a
second cycle. See [11](11-open-questions.md) (Q6).

## 3. Timers: when each one starts

| Timer                     | Starts when                                          | Ends when                                        | On expiry                               |
| ------------------------- | ---------------------------------------------------- | ------------------------------------------------ | --------------------------------------- |
| `cycle.positionTimeoutS`  | step 1 is done (entry barrier pulse acknowledged)    | S2 stable-high                                   | Abort `position_timeout`                |
| `cycle.positionStableMs`  | S2 first reads `high`                                | S2 has read `high` in every sample for this long | —                                       |
| `cycle.weighmentTimeoutS` | the **first** kiosk push attempt starts (step 3)     | a `vehicle pass` or `vehicle failed` arrives     | Abort `weighment_timeout`               |
| `cycle.clearTimeoutS`     | step 5 is done (exit barrier pulse acknowledged)     | all enabled sensors stable-low                   | Log `clear_timeout`, **release anyway** |
| `cycle.clearStableMs`     | the first sample where all enabled sensors are `low` | all samples stay `low` for this long             | —                                       |

`StableCondition` rules (one class, used everywhere a "stable for N ms" test
exists, including `cycle.admissionClearMs`):

- It is fed `(value, monotonicMs)` samples.
- Any sample that is not the target value resets it. That includes
  `unknown`.
- A gap between two samples larger than `3 × sensors.pollIntervalMs` also
  resets it. A slow ADAM read must never be credited as stable time.
- During a cycle the sensor poll is **one attempt per read** (no retry
  loop). The next read starts `sensors.pollIntervalMs` after the previous one
  finished.

## 4. The cycle, step by step

`Abort` = go to section 6. All timings are config keys
([06](06-configuration.md)).

| #   | State                | Action                                                                                                                                                                                   | Done when                             | On failure                                                                                                                        |
| --- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `OPENING_ENTRY`      | `BarrierController.open(side)`. Then fire **detached** (not awaited): LED `show(side, number)` and speaker `play(side, MOVE_FORWARD)`                                                    | Relay ON, pulse, OFF acknowledged     | `fault` → Abort `entry_barrier_fault`. LED and speaker failures: warn, continue                                                   |
| 2   | `AWAITING_POSITION`  | Poll sensors. Feed S2 `high` into a `StableCondition`. Also watch for "vehicle left" (see notes)                                                                                         | S2 stable-high for `positionStableMs` | `positionTimeoutS` → Abort `position_timeout`. Vehicle left → Abort `vehicle_left`                                                |
| 3   | `SENDING_TO_KIOSK`   | Open the weighment slot, then `POST` the number to the kiosk. Up to `kiosk.retryAttempts` **total attempts**, each `kiosk.timeoutMs`, wait `attempt × kiosk.retryBackoffMs` between them | HTTP 200, or the slot resolves        | All attempts failed and no callback seen → Abort `kiosk_unreachable`                                                              |
| 4   | `AWAITING_WEIGHMENT` | Wait for the slot. Watch the sensors for "vehicle left"                                                                                                                                  | `vehicle pass` received               | `vehicle failed` → Abort `weighment_failed`. `weighmentTimeoutS` → Abort `weighment_timeout`. Vehicle left → Abort `vehicle_left` |
| 5   | `OPENING_EXIT`       | Read the sensors once. If **all** are `low`, Abort `vehicle_left`. Otherwise (`high` or `unknown`) `open(opposite(side))`                                                                | Relay ON, pulse, OFF acknowledged     | `fault` → Abort `exit_barrier_fault`                                                                                              |
| 6   | `AWAITING_CLEAR`     | Poll sensors. Feed "all enabled sensors low" into a `StableCondition`                                                                                                                    | All low for `clearStableMs`           | `clearTimeoutS` → log `clear_timeout` at **error**, continue to release                                                           |
| 7   | `COMPLETED`          | Release (see §6): log, free the lock, write `lastReleaseAt`, add the number to the recent list, then fire the LED clear detached                                                         | —                                     | —                                                                                                                                 |

Notes:

- **Step 1 before the LED and speaker.** The barrier is the critical action.
  LED and speaker are fired right after it and the cycle never waits for them.
- **Step 2 is "stable high", not "first high".** A truck rolling over S2 must
  not trigger it. `cycle.positionStableMs` (default 5000) also serves as the
  settling time before weighing.
- **"Vehicle left" in step 2:** it is armed only after the middle sensor or the
  exit end has read `high` at least once. The entry end alone does not arm it:
  on 17 Dec 14 cycles on wb1 were cancelled 5-10 s after the start because the
  entry end read `high` and then went dark while the truck was still driving on
  (the kiosk weighed those trucks 90-130 s later and was refused). Once armed,
  all enabled sensors `low` and stable for `clearStableMs` aborts the cycle with
  `vehicle_left`. If it never armed, keep waiting until `positionTimeoutS` (the
  truck may still be driving up, or backed out: the queue then waits for the timeout).
- **"Vehicle left" in step 4:** all enabled sensors `low` and stable for
  `clearStableMs`. A flicker is absorbed by the stable window.
- **Step 3 opens the weighment slot before the first `POST`.** The kiosk can
  call back within milliseconds of the ACK. The kiosk push is marked
  `pushStarted` synchronously, before the first `fetch`.
- **A callback while step 3 is still retrying** resolves the slot. The retry
  loop stops at once (it checks the slot before every attempt and after every
  failed attempt). `vehicle pass` then moves on to step 5. `vehicle failed`
  aborts `weighment_failed`. A late success must never be turned into
  `kiosk_unreachable`.
- **A timed-out push may have been delivered.** The retry can therefore
  deliver a duplicate. The kiosk handles a repeated number and carries on
  with the last one (confirmed, [11](11-open-questions.md) Q15).
- **Step 5 reads the sensors once.** An empty platform means the truck left or
  was removed, so nothing is opened. `unknown` still opens the exit: the vehicle
  is weighed, and a barrier opening toward the exit lane is the safe direction.
- **Step 6 may time out without aborting.** The lock is safe to release even if
  the platform never clears, because admission check 7 refuses the next vehicle
  while sensors read `high`. The error log `clear_timeout` is how a site learns
  about it (tailgating truck, stuck sensor).
- **No LED or speaker output in steps 3–6 in v1.** Only entry-side "show
  number" and the final "clear". More prompts are YAGNI
  ([04 §8](04-architecture.md)).
- **Exit-only cycle (late pass, §7)** starts at step 5.

## 5. Boot and the relay guard

A relay left energised is the worst fault: a barrier held open, or a coil that
never re-arms. ADAM keeps its output state when the PC dies, so a crash or a
power cut between "ON" and "OFF" leaves it on.

- The ADAM adapter keeps a set `pendingOff`. At boot it contains **both**
  barrier coils.
- A background "relay guard" writes OFF for every coil in `pendingOff`,
  retrying every `adam.retryBackoffMs` until each succeeds, and logs `error`
  per failed attempt. It does not depend on the lock.
- `BarrierController.isSafe()` is `pendingOff.isEmpty()`. Until it is true,
  admission answers `409` (`relay_unsafe`). Boot itself still succeeds with
  ADAM offline.
- At boot the controller also blanks both LEDs (best effort, detached), because
  a crash can leave a stale number on a sign.

### Relay pulse (`open(side)`)

1. Add the coil to `pendingOff`.
2. Write coil ON (up to `adam.retryAttempts` total attempts).
3. If ON **failed or timed out**, do **not** assume nothing was energised: a
   Modbus write can execute and lose its reply. The coil stays in `pendingOff`,
   the guard starts, and `open()` returns `fault`.
4. If ON succeeded: wait `barrier.pulseMs` (abortable), write OFF. On success
   remove the coil from `pendingOff` and return `ok`.
5. If OFF fails, the coil stays in `pendingOff`, the guard keeps retrying, and
   `open()` returns `ok` (the barrier did open). The next admission is blocked
   by `isSafe()` until OFF succeeds.

## 6. Abort and release

Every cycle end, normal or not, runs one `release` in a `finally` block that
cannot be skipped, in this order:

1. Log `cycle_completed` or `cycle_aborted` with `reason`, `state`, `cycleId`,
   `vehicleNumber`, `side`, durations and the last known sensor snapshot.
2. **Free the lock** and write `lastReleaseAt` (cycles only, never an
   admission rejection).
3. On `COMPLETED`: add the number to the recent list. On an abort the number is
   **not** added, so a legitimate retry of the same number is not blocked.
4. If the abort reason is `kiosk_unreachable`, `weighment_failed` or
   `weighment_timeout`: store `lastAbort = {number, side, at}` for the late-pass
   rule (§7).
5. Fire the entry-side LED `clear` **detached**, with its own timeout. A dead
   sign must never delay the lock release. Skipped for `shutdown`.

`operator_reset` (a person pressed reset, [13](13-operator-tui.md)) follows the
same release with two differences: it does **not** write `lastReleaseAt` (so
no cooldown) and it stores no `lastAbort` (no late pass).

Aborts **never**:

- close a barrier (we never close barriers);
- open the exit barrier;
- retry the whole cycle.

If a truck is left on the platform after an abort, sensors stay high.
Admission check 7 keeps refusing new vehicles until someone moves it. That is
the intended behaviour. The sensors are the safety net, not stored state.

An abort in `finally` never throws. Any unexpected exception in the workflow
is logged and turned into `internal_error`, and an `unhandledRejection` during
an active cycle aborts that cycle with `internal_error`.

## 7. Kiosk callback: `POST /vehicle-pass`

The kiosk does not change (D5) and does not know the cycle id. The controller
finds the cycle by **vehicle number**. Payload details are in
[05 §3](05-api-contracts.md).

Rules, in order:

1. Parse the body as JSON whatever the `Content-Type` says (the reference
   server does the same). Check the source-IP allow-list ([06](06-configuration.md)).
   There is no token: the kiosk sends none.
2. `message` maps to an outcome: success words `vehicle pass`, `pass`,
   `success`; failure words `vehicle failed`, `vehicle fail`, `failed`, `fail`.
   Anything else is `400`.
3. A **success** outcome must carry `data.vehicleNo`. Missing or wrong type is
   `400`.
4. **Active cycle, `pushStarted`, and the number matches** (or the outcome is
   a failure **without** any number, which applies to the active cycle): resolve
   the slot. Respond `200`.
5. **Late pass.** No active cycle, `lastAbort` matches the number, the
   outcome is success, the time since `lastAbort.at` is at most
   `cycle.lateCallbackWindowS`, the process is not shutting down, and one
   sensor read shows at least one sensor `high`: reserve the lock and run an
   exit-only cycle (steps 5–7), logging `late_pass_accepted`. Respond `200`.
   If the platform reads all `low` or `unknown`, nothing opens, respond `409`.
   `lastAbort` is cleared once used and whenever a new cycle starts.
   Reason: a truck stuck between closed barriers after `weighment_timeout` or
   `kiosk_unreachable` is released when the operator's re-run finally succeeds.
   The kiosk never retries a rejected callback (it ignores the `409`), so this
   is the only automatic way out. After the window the manual release is
   needed.
6. Anything else is `409` `vehicle_pass_unmatched`. Nothing happens. A late or
   duplicate callback is harmless. The second callback for the same cycle is
   `409`.
7. Respond immediately. The cycle continues in its own task. The HTTP handler
   never waits for barriers.
8. `data.weight` and `data.backendId` are logged. They are not stored or acted
   on.

## 8. Exit and the next vehicle

- The lock is released only at the end of step 7 of §4.
- Until then ANPR gets `409`, including for the rear plate of the departing
  vehicle (usually the same string, covered by the recent window once the
  cycle completes).
- After release, `cycle.cooldownAfterReleaseS` (default 10 s) blocks admission
  briefly. The recent-vehicles window blocks the same number for
  `cycle.recentVehicleWindowS` (default 300 s), counted from the release of a
  **completed** cycle.
- The recent list is pruned lazily on every read. It holds only a few entries.

## 9. Timing at a glance (defaults)

| Phase                          | Typical          | Limit                               |
| ------------------------------ | ---------------- | ----------------------------------- |
| Admission sensor check         | about 1 s        | `admissionClearMs + adam.timeoutMs` |
| Barrier pulse                  | 2 s              | `adam.retryAttempts`                |
| Drive onto platform and stop   | driver dependent | 180 s                               |
| Stable-high on S2              | 5 s              | —                                   |
| Kiosk push                     | < 1 s            | 3 attempts × 5 s                    |
| Weighing and printing          | kiosk dependent  | 300 s from the first push           |
| Exit barrier to platform clear | driver dependent | 120 s                               |
| Clear stable                   | 3 s              | —                                   |
| Cooldown                       | 10 s             | —                                   |
| Late-pass window               | —                | 900 s                               |

## 10. What the log must show for one cycle

```
cycle_started   cycleId vehicleNumber side weighbridgeId
barrier_opened  cycleId side=entry
led_shown / audio_played  (or *_failed, warn)
positioned      cycleId waitedMs
kiosk_sent      cycleId attempt
vehicle_pass    cycleId outcome weight backendId
barrier_opened  cycleId side=exit
platform_clear  cycleId waitedMs
cycle_completed cycleId totalMs
```

On abort, `cycle_aborted` replaces the tail. One `cycleId` ties every line
together, which replaces the database audit trail the Python project had.
Other events: `admission_rejected` (with the internal reason and the
per-sensor state), `vehicle_pass_unmatched`, `late_pass_accepted`,
`clear_timeout`, `adam_offline` / `adam_online`, `relay_guard_retry`,
`platform_occupied` / `platform_clear` / `sensors_unknown` (idle monitor,
[02 §3](02-hardware.md)).
