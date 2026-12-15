# 07 — Failure Modes

For each failure: how it is detected, what the controller does, what the
operator sees. Abort mechanics are in [03 §6](03-cycle-flow.md). Abort reasons
below are the `AbortReason` enum from [03 §1](03-cycle-flow.md).

Guiding rules:

1. **Fail closed on sensors.** `unknown` is never `clear`.
2. **Never open the entry barrier blind.** If the platform state cannot be
   read, no cycle starts. (The exit barrier opens after a weighment even on
   `unknown`: see [03 §4](03-cycle-flow.md) step 5.)
3. **Never close a barrier.** The site does that.
4. **Always release the lock.** The platform sensors, not stored state, stop
   the next vehicle if a truck is stuck.
5. **Best-effort devices never stop a cycle.** LED and speaker.
6. **Never leave a relay energised.** OFF is attempted after every ON,
   whatever the ON result, and at boot ([03 §5](03-cycle-flow.md)).

## 1. Admission failures (no cycle starts)

| Situation                                        | Detected by            | Controller does                                                        | ANPR sees     |
| ------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------- | ------------- |
| Cycle in `ADMITTING`                             | `activeCycle.state`    | Reject (`admitting`)                                                   | `409`         |
| Operator hold is on                              | hold flag              | Reject (`held`)                                                        | `409`         |
| Cycle already running                            | `activeCycle` set      | Reject (`busy`) or idempotent `202`                                    | `409` / `202` |
| Same number, other side                          | `activeCycle`          | Reject, warn (`side_mismatch`)                                         | `409`         |
| A relay may be energised, or boot reset not done | `isSafe()`             | Reject (`relay_unsafe`)                                                | `409`         |
| Cooldown after release                           | monotonic timestamp    | Reject (`cooldown`)                                                    | `409`         |
| Same plate completed recently                    | recent list            | Reject (`recent`)                                                      | `409`         |
| A sensor is high                                 | admission sensor check | Release reservation, reject (`pad_occupied`), log the per-sensor state | `409`         |
| A sensor is `unknown` (ADAM down)                | admission sensor check | Release reservation, reject (`sensors_unknown`)                        | `409`         |
| Wrong token                                      | `onRequest` hook       | Reject                                                                 | `401`         |
| Bad or oversize or non-JSON body                 | zod / Fastify          | Reject                                                                 | `400`         |
| Shutting down                                    | flag                   | Reject                                                                 | `503`         |

Rejection log noise: the first rejection per `(number, reason)` in a 60 s span
logs at `info`, repeats at `debug`. The coordinator keeps one small map for
that and prunes it on every write.

## 2. Cycle aborts

"Typical" columns describe what site hardware usually does. The controller does
not control or read them.

| Abort reason          | Trigger                                                                                                                                          | Vehicle on platform? | Operator action                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `operator_reset`      | An operator pressed reset or ran the emergency macro ([13](13-operator-tui.md))                                                                  | Maybe                | The operator decided. The lock is free, no cooldown, no late pass. A truck still on the platform keeps admission at `409` until it leaves. |
| `entry_barrier_fault` | Relay ON failed after retries                                                                                                                    | No                   | Check ADAM and wiring. The relay guard keeps forcing OFF.                                                                                  |
| `position_timeout`    | S2 not stable-high within `cycle.positionTimeoutS`                                                                                               | Maybe                | Look at the platform. Log shows the sensor snapshot. An end sensor high with S2 never high means S2 is suspect.                            |
| `vehicle_left`        | A sensor had read high, then all enabled sensors low for `clearStableMs` (step 2 or 4), or the platform was empty before the exit pulse (step 5) | No                   | None. The truck reversed or was moved.                                                                                                     |
| `kiosk_unreachable`   | No ACK after all attempts, no callback seen                                                                                                      | **Yes**              | Fix kiosk or network. A late `vehicle pass` still releases the truck (see below).                                                          |
| `weighment_failed`    | Kiosk sent `vehicle failed`                                                                                                                      | **Yes**              | Operator re-runs at the kiosk. A later `vehicle pass` releases the truck (see below), or move the truck.                                   |
| `weighment_timeout`   | No callback in `cycle.weighmentTimeoutS`                                                                                                         | **Yes**              | Operator checks the kiosk. A later `vehicle pass` releases the truck.                                                                      |
| `exit_barrier_fault`  | Exit relay ON failed after retries                                                                                                               | **Yes**              | Open the exit barrier manually (see prerequisite in [01 §8](01-overview-and-scope.md)).                                                    |
| `internal_error`      | Unexpected exception in the workflow                                                                                                             | Unknown              | Read the log. File a bug.                                                                                                                  |
| `shutdown`            | SIGTERM during a cycle                                                                                                                           | Unknown              | None. Next start refuses until sensors clear.                                                                                              |

**Late pass.** After `kiosk_unreachable`, `weighment_failed` and
`weighment_timeout` the controller remembers the number for
`cycle.lateCallbackWindowS`. A `vehicle pass` for that number then runs the
exit sequence, but only if at least one sensor currently reads `high` (the
truck is really there) and the lock is free. Without that, a re-run at the
kiosk would return `409` and the truck would stay trapped between two closed
barriers. A site-side manual or key-switch barrier release is still a
commissioning prerequisite.

After every abort the lock is free, the entry LED clear has been fired, and
the next admission is gated by the sensors. If a truck is still on the
platform, ANPR keeps getting `409`. This is the design.

Not an abort: `clear_timeout`. The weighment succeeded and the exit barrier
opened. If the platform never reports clear, the controller logs
`clear_timeout` at `error` and still releases. Admission then refuses on high
sensors. Typical causes: a second truck followed through, or a stuck sensor.

## 3. Hardware faults

| Fault                                   | Effect                        | Behaviour                                                                                                                                                                                                                                 |
| --------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADAM unreachable at boot                | `pendingOff` stays full       | Boot succeeds. The relay guard retries. Admission returns `409` (`relay_unsafe`) until the first successful OFF.                                                                                                                          |
| ADAM drops mid-cycle                    | Reads return `unknown`        | `AWAITING_POSITION` times out (`position_timeout`). `AWAITING_WEIGHMENT` is unaffected (`unknown` is not "all low"). `AWAITING_CLEAR` hits `clear_timeout` and releases. Relay calls retry, then abort. It is **not** an immediate abort. |
| ADAM cable pulled, socket half-open     | Requests time out             | Any timeout or socket error destroys the socket. The next request opens a new one. TCP keepalive is on (10 s). No restart is needed after the cable is back.                                                                              |
| ADAM offline for long                   | Everything is `409`           | `adam_offline` is logged once per transition by the idle monitor ([02 §3](02-hardware.md)), at `error`. `adam_online` when it returns.                                                                                                    |
| Relay ON fails or times out             | State of the coil unknown     | The coil stays in `pendingOff`. The guard forces OFF until it succeeds. The cycle aborts `entry_barrier_fault` (or `exit_barrier_fault`).                                                                                                 |
| Relay ON succeeds, OFF fails            | Barrier relay stays energised | The guard retries OFF every `adam.retryBackoffMs`, logging `error`. The cycle continues. Admission is `409` (`relay_unsafe`) until OFF succeeds.                                                                                          |
| Sensor stuck high                       | Platform looks occupied       | Admission refuses forever. The per-sensor state is in the log. If it is an end sensor, remove it from `sensors.ends`.                                                                                                                     |
| Sensor stuck low (S2)                   | Never positioned              | `position_timeout`. The truck sits on the platform, the controller opens the entry barrier each time. Fix the sensor.                                                                                                                     |
| LED unreachable                         | Number not shown              | Warn, continue. Driver may not know to proceed.                                                                                                                                                                                           |
| LED login token not found               | Write skipped                 | Warn, continue.                                                                                                                                                                                                                           |
| LED dead                                | `show`/`clear` time out       | Never delays the lock: `clear` is detached ([03 §6](03-cycle-flow.md)).                                                                                                                                                                   |
| No default audio output / `aplay` fails | No prompt                     | Warn, continue.                                                                                                                                                                                                                           |
| Kiosk slow                              | Push retries                  | Up to `kiosk.retryAttempts`, then `kiosk_unreachable`.                                                                                                                                                                                    |

## 4. Process-level events

| Event                                                      | Behaviour                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container restart while an operator hold is on             | The hold is not persisted (D9). Admissions resume at boot. The boot log says `hold_lost`. A maintenance hold must be set again after a restart.                                                                                                                                                                                                                                              |
| Container restart mid-cycle (any cause, including a crash) | State is lost (D4). Boot sets `pendingOff` to both coils, so the relay guard forces both OFF, and blanks both LEDs. Admission then gates on sensors, so a truck on the platform blocks the next vehicle. A late `/vehicle-pass` gets `409` (no `lastAbort`), and the operator handles the truck by hand.                                                                                     |
| Host power cut with a relay energised                      | Same as above. ADAM has no fallback to OFF, so the coil stays ON until the next boot ([02 §3](02-hardware.md)).                                                                                                                                                                                                                                                                              |
| `SIGTERM` / `SIGINT`                                       | In this order: (1) set the shutting-down flag, `503` for new `POST`s; (2) abort the active cycle with `shutdown` (a pulse sleep is interrupted at once); (3) `BarrierController.shutdown()` writes OFF to every coil with the shortest timeout, budget at least 6 s; (4) skip the LED clear (boot blanks it); (5) close the server; (6) exit. Hard limit 12 s, under the 15 s compose grace. |
| `uncaughtException`                                        | Log `fatal`, run the same relay OFF step with a 3 s budget, exit so Docker restarts the process.                                                                                                                                                                                                                                                                                             |
| `unhandledRejection`                                       | Log `fatal`. If a cycle is active, abort it with `internal_error` (the lock is released by `finally`). The process continues.                                                                                                                                                                                                                                                                |
| Clock jumps (NTP)                                          | No effect. Every duration, cooldown and window uses `monotonicMs()`.                                                                                                                                                                                                                                                                                                                         |

## 5. Callback edge cases

| Case                                                   | Behaviour                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Callback arrives before the kiosk push returns         | Accepted. The weighment slot is opened before the first `POST` to the kiosk. |
| Callback arrives while the kiosk push is retrying      | Accepted. The retries stop. `vehicle pass` continues to step 5.              |
| `vehicle failed` before the first ACK                  | Abort `weighment_failed`.                                                    |
| `vehicle failed` without a vehicle number              | Applies to the active cycle (as in the reference).                           |
| `vehicle pass` without a vehicle number                | `400`.                                                                       |
| Callback with a different number than the active cycle | `409`, ignored, logged `vehicle_pass_unmatched`.                             |
| Duplicate callback                                     | Second one gets `409`.                                                       |
| Callback after abort or release                        | Late pass rules ([03 §7](03-cycle-flow.md)), otherwise `409`.                |
| Callback numbers lose leading zeros                    | Handled by normalisation ([05 §3](05-api-contracts.md)).                     |
| Non-JSON, wrong content type                           | Parsed as JSON anyway. If it is not JSON, `400`.                             |
| Callback during `ADMITTING` or `AWAITING_POSITION`     | `409`. The kiosk was not asked yet.                                          |

## 6. Known weak spots (accepted in v1)

1. **No barrier-position feedback.** Not needed: a pulse only ever opens. If
   the arm is already up, nothing changes.
2. **A restart loses the "who is on the platform" fact.** Sensors say _that_
   something is there, not _which_ vehicle. Mitigation is manual (D4).
3. **A ghost cycle.** If ANPR sends a re-read or a misread of a truck that
   already left, the entry barrier opens toward an empty platform, and the
   _next real truck_ that stops on S2 is weighed under the ghost's number. The
   controller cannot tell the two trucks apart. Mitigations: the 10 s cooldown,
   the 300 s recent window (same string only), `vehicle_left` when a vehicle
   leaves before it positions, and ANPR's camera placement (Q6). The
   commissioning dry run must replay real rear-plate reads
   ([09 §7](09-testing-strategy.md)).
4. **`/vehicle-pass` has no header auth.** The kiosk sends no token. The
   source-IP allow-list is the only protection.
5. **S2 is not proof that a long truck is fully on the platform.** A very long
   truck can partly overhang. The weight may be partial. Q11 covers the
   commissioning test with the longest legal truck.
6. **Tailgating is unsupported.** A second truck following through the entry
   barrier sits on S1 or S3. The cycle then ends with `clear_timeout` and every
   later admission is `409` until that truck leaves. The site must close the
   entry barrier within about 2 s after the truck passes (loop or IR beam).
   Commissioning prerequisite ([01 §8](01-overview-and-scope.md)).
7. **Shared entry and exit lane (confirmed).** The exit barrier is also the
   other side's entry barrier. While the exit barrier is open, a truck queued
   on that side can drive onto the platform. The controller cannot stop it.
   That truck has no cycle, so the sensors stay high and every admission is
   `409` (`pad_occupied`) until it is moved by hand. The site must keep far-side
   traffic behind a stop line or signal while a cycle runs. Commissioning
   checks this (09 §7 step 15). The `platform_occupied_after_exit` error log is
   how it is noticed.
8. **Two-axle trucks** can briefly clear S2 while rolling. The stable-high
   window absorbs that.
9. **A rejected `/vehicle-pass` is lost.** The kiosk ignores a `409` and waits
   for the next scan, so it never retries. After `late_pass` expires, or when
   no sensor reads high, the only way to free the truck is the manual barrier
   release.
10. **Relay left ON by a power cut** (ADAM has no fallback): see
11. **The TUI is only as alive as the PC, ADAM and the host.** When any of them is down, only the site's own manual barrier release works ([13 §8](13-operator-tui.md)).
12. **A manual open is blind.** The operator can open a barrier with a truck mid-weighing or the platform occupied. That is deliberate. It is attributable (`X-Operator` in the log) and the sensors still gate the next admission.
    [02 §3](02-hardware.md).
