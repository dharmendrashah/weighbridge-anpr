# 09 — Testing Strategy

Goal: prove the cycle logic without hardware, prove each adapter speaks its
protocol, and give the site a safe way to check the real devices.

## 1. Layers

| Layer            | Scope                                                                                                         | Tools                          | Hardware |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------- |
| Unit             | Pure domain and `AdmissionPolicy`, `StableCondition`, `normaliseVehicleNumber`, `opposite`, config validation | Vitest                         | none     |
| Workflow         | `CycleWorkflow` and `CycleCoordinator` with in-memory fakes and a fake clock                                  | Vitest                         | none     |
| Adapter contract | Each real adapter against a protocol fake                                                                     | Vitest + local fake servers    | none     |
| HTTP             | Routes through Fastify `inject()` with a real coordinator and fake ports                                      | Vitest                         | none     |
| Admin            | Operator routes through `inject()`, plus one real Unix socket round trip                                      | Vitest                         | none     |
| TUI              | Rendering and key handling against fixed snapshots                                                            | Vitest + `ink-testing-library` | none     |
| Smoke            | Built container boots and answers `/health`                                                                   | CI shell step                  | none     |
| Bench            | Real devices, operator-driven                                                                                 | `dist/bench.js`                | yes      |

Coverage is a smell detector, not a target. The scenario matrix below matters
more than a percentage.

## 2. Fakes

In `test/fakes/`, one per port, all honouring the contracts in
[04 §3](04-architecture.md):

| Fake                                | Controls                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `FakeBarrierController`             | Records calls. Can be set to `fault` on the Nth call. Models `pendingOff` / `isSafe()`.                                                    |
| `FakePlatformSensors`               | Scriptable `{ middle, ends }` over time. Can return `unknown`. Can be slow (a read that takes N virtual ms).                               |
| `FakeLedDisplay`, `FakeAudioPlayer` | Record calls. Can fail.                                                                                                                    |
| `FakeKioskClient`                   | Acks, fails, or delays. Can trigger the callback.                                                                                          |
| `FakeClock`                         | Virtual monotonic time and a separate settable wall clock. `sleep` advances only when the test says so, and resolves `'aborted'` on abort. |
| `FakeLogger`                        | Collects events so tests can assert `cycle_aborted` reasons and rejection reasons.                                                         |

A 5-minute cycle must run in milliseconds of real time.

## 3. Scenario matrix (workflow level)

| #   | Scenario                                                                         | Expect                                                                                                                           |
| --- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Happy path, LEFT                                                                 | Entry coil LEFT, LED LEFT, audio LEFT, exit coil RIGHT, lock free, number in recent list                                         |
| 2   | Happy path, RIGHT                                                                | Mirror of 1                                                                                                                      |
| 3   | Two requests at the same instant                                                 | One `202`, one `409`                                                                                                             |
| 4   | Same vehicle and side retried while active (after admission)                     | Same `cycleId`, one cycle                                                                                                        |
| 5   | Retry arrives **during** `ADMITTING`                                             | `409`, never `202`. If admission then fails, ANPR was not told "accepted"                                                        |
| 6   | Same number, other side, while active                                            | `409`, warn `side_mismatch`                                                                                                      |
| 7   | Placeholder number (`"0"`) while a cycle is active                               | `409`, not `202`. After a completed cycle a placeholder is **not** refused by the recent window                                  |
| 8   | Platform occupied at admission                                                   | `409`, reservation released, `lastReleaseAt` unchanged (a retry does not restart the cooldown)                                   |
| 9   | Sensor `unknown` at admission                                                    | `409`. A mix of `high` and `unknown`: either reason is fine, still `409`                                                         |
| 10  | Sensor flickers low-high inside `admissionClearMs`                               | `409`                                                                                                                            |
| 11  | Cooldown active / recent plate                                                   | `409`                                                                                                                            |
| 12  | Abort, then the same number again after the cooldown                             | Accepted (aborts do not enter the recent list)                                                                                   |
| 13  | Boot with ADAM down                                                              | Boot succeeds. Admission `409` (`relay_unsafe`) until the relay guard's first OFF succeeds, then `202` works                     |
| 14  | Entry relay ON times out after the write executed                                | Abort `entry_barrier_fault`, **OFF is still sent** until acknowledged                                                            |
| 15  | LED fails / is dead                                                              | Cycle completes, warning logged. A dead LED delays the lock release by under 100 ms                                              |
| 16  | Speaker fails                                                                    | Cycle completes, warning logged                                                                                                  |
| 17  | S2 flickers high-low-high                                                        | Not positioned until stable for `cycle.positionStableMs`                                                                         |
| 18  | A slow sensor read (gap above `3 × pollIntervalMs`) between two `high` samples   | Stable timer resets, no credit for the gap                                                                                       |
| 19  | `unknown` sample inside the stable window                                        | Stable timer resets                                                                                                              |
| 20  | S2 never stable                                                                  | Abort `position_timeout`, sensor snapshot in the log                                                                             |
| 21  | Truck reverses off after a sensor read high                                      | Abort `vehicle_left` before `positionTimeoutS`                                                                                   |
| 22  | Kiosk fails twice then acks                                                      | Cycle continues, three attempts logged                                                                                           |
| 23  | Kiosk never acks                                                                 | Abort `kiosk_unreachable`, `lastAbort` stored                                                                                    |
| 24  | Callback arrives before the kiosk push returns                                   | Accepted                                                                                                                         |
| 25  | Callback `vehicle pass` arrives **while the push is retrying**                   | Retries stop, cycle continues to the exit, no `kiosk_unreachable`                                                                |
| 26  | `vehicle failed` before the first ACK / with no vehicle number                   | Abort `weighment_failed`                                                                                                         |
| 27  | No callback                                                                      | Abort `weighment_timeout`, timer counted from the first push attempt                                                             |
| 28  | Platform goes empty during weighing                                              | Abort `vehicle_left` after `clearStableMs`                                                                                       |
| 29  | Callback with wrong number                                                       | `409`, cycle unaffected                                                                                                          |
| 30  | Callback number `0` for plate `"0000"`                                           | Matches                                                                                                                          |
| 31  | `vehicle pass` without a vehicle number / number is `null`, `true`, `{}`, `1e21` | `400`                                                                                                                            |
| 32  | Duplicate callback                                                               | Second `409`                                                                                                                     |
| 33  | Late `vehicle pass` after `weighment_timeout`, sensor high                       | Exit-only cycle runs (exit coil, clear, release)                                                                                 |
| 34  | Late `vehicle pass`, sensors all low or `unknown`, or window expired             | `409`, nothing opens                                                                                                             |
| 35  | Platform empty at the exit pulse (step 5)                                        | Abort `vehicle_left`, nothing opened                                                                                             |
| 36  | Exit relay fault                                                                 | Abort `exit_barrier_fault`                                                                                                       |
| 37  | Platform never clears                                                            | `clear_timeout` logged at `error`, lock released, next admission `409`                                                           |
| 38  | Relay OFF fails after ON                                                         | OFF retried until success, `isSafe()` false meanwhile, admission `409`                                                           |
| 39  | Unexpected exception in workflow                                                 | Abort `internal_error`, lock free                                                                                                |
| 40  | `unhandledRejection` during a cycle                                              | Cycle aborted `internal_error`                                                                                                   |
| 41  | Shutdown mid-pulse                                                               | Pulse interrupted, OFF written for every coil, abort `shutdown`, LED clear skipped                                               |
| 42  | Shutdown during `ADMITTING`                                                      | Reservation released, `503`                                                                                                      |
| 43  | Damaged end sensor removed from config                                           | Cycle runs on S2 plus the remaining end sensor                                                                                   |
| 44  | Wall clock jumps ±1 h mid-run                                                    | No effect on cooldown, recent window or timers                                                                                   |
| 45  | `sensors.ends` omitted in config                                                 | Boot refuses                                                                                                                     |
| 46  | Operator opens LEFT barrier, no cycle                                            | One pulse on the LEFT coil, no lock taken, `operator_action` logged                                                              |
| 47  | Operator opens a barrier during a cycle                                          | Pulse done, the cycle is unaffected                                                                                              |
| 48  | Two opens for the same coil at once                                              | Serialised, the pulses never overlap                                                                                             |
| 49  | Open while that coil is `pendingOff`                                             | Waits for the guard to clear OFF first, then pulses. If ADAM is down: `fault`                                                    |
| 50  | Open both, one coil faults                                                       | Both results returned, the healthy side still pulsed                                                                             |
| 51  | Reset in `AWAITING_WEIGHMENT`                                                    | Abort `operator_reset`, lock free, entry LED clear fired, no barrier moved, no cooldown, not in recent list, no late-pass memory |
| 52  | Reset during `ADMITTING`                                                         | `409 admitting`, nothing changes                                                                                                 |
| 53  | Reset or force finish with a stale `cycleId`                                     | `409 stale_cycle`, the new cycle is untouched                                                                                    |
| 54  | Reset during a pulse                                                             | The pulse finishes and OFF is written, then the abort                                                                            |
| 55  | Force finish in `AWAITING_WEIGHMENT`, platform empty                             | Exit pulse still happens, cycle `COMPLETED`, `forced` true, number in recent list                                                |
| 56  | Force finish in `OPENING_ENTRY`, `OPENING_EXIT`, `AWAITING_CLEAR`                | `409 not_allowed_in_state`                                                                                                       |
| 57  | Force finish while the kiosk push is retrying                                    | Retry loop stops, exit steps run                                                                                                 |
| 58  | Hold on, then a new vehicle, a retry of the active one, and a late pass          | `409`, `202` idempotent, late pass works. Resume restores admission                                                              |
| 59  | Emergency during a cycle, and the TUI is killed right after sending it           | Hold set, cycle reset, both barriers opened anyway                                                                               |
| 60  | Emergency during `ADMITTING`                                                     | Waits for the cycle to be reservable, then resets and opens both                                                                 |
| 61  | Relays OFF during a pulse                                                        | Pulse cut, both coils acknowledged OFF, header shows pending OFF until then, `isSafe()` false meanwhile                          |
| 62  | Guards reset                                                                     | Cooldown and recent cleared. Late-pass memory only if asked                                                                      |
| 63  | Missing or invalid `X-Operator`                                                  | `400`, no action taken                                                                                                           |
| 64  | Any admin `POST` during shutdown                                                 | `503 shutting_down`                                                                                                              |
| 65  | `GET /admin/status` while ADAM is down                                           | Answers within its budget, sensors `unknown`, ADAM `online:false`                                                                |

A scenario passes only if the lock is free at the end (except 41, where the
process exits) and the LED clear has been fired (except `shutdown`).

## 4. Adapter contract tests

The same suite runs against the fake and the real adapter wired to a protocol
fake. This is how Liskov is kept honest.

| Adapter    | Protocol fake                                                                                                                     | Checks                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ADAM       | `modbus-serial` TCP server in the test                                                                                            | FC02 single-request snapshot of all sensors, FC05 ON/OFF order and timing, write retries, **no** retry on reads, `unknown` on read failure, mutex held per request and not across the pulse, socket destroyed after a timeout and **recovery after the fake drops mid-session without a restart**, `pendingOff` at boot, OFF after a failed ON, `shutdown` within budget |
| Telnet LED | `FakeTelnetSign`: a `node:net` server that sends `IAC DO` on connect, records what each connection wrote, and can chatter forever | Options refused with `WONT`, exact bytes `!row1@`, `clear` is `!@`, 30-char and ASCII-only rule, `!`/`@` stripped, refused connection fails, a sign that never settles fails at the timeout, one connection at a time                                                                                                                                                    |
| Kiosk      | Local HTTP server                                                                                                                 | Body shape and `Content-Type`, success only on `200`, timeout                                                                                                                                                                                                                                                                                                            |
| Audio      | Fake `aplay` script                                                                                                               | Exact arguments (`-q <clip>`, no `-D`), serialised plays, SIGTERM then SIGKILL on timeout                                                                                                                                                                                                                                                                                |

## 5. HTTP tests

Run through `inject()`. Post the literal examples from
[05](05-api-contracts.md) and assert status and body. Include: missing token
(`401` before a bad body is looked at), bad side, empty number, number as JSON
integer in `/vehicle-pass`, unknown `message`, every accepted `message` word,
a `/vehicle-pass` body sent as `text/plain` and with no `Content-Type`
(still parsed), malformed JSON (`400` in the contract shape, not Fastify's),
an oversize body, an unknown route (`404` in the contract shape),
a source IP outside the allow-list (`403`),
`503` while shutting down with `/health` still `200`, and a redaction check
that no token appears in the logs.

### Admin and TUI tests

Admin routes ([13 §4](13-operator-tui.md)) run through `inject()` over the same
app factory. One test binds a real temporary Unix socket to prove the client
path. TUI tests render fixed status and stats snapshots (normal, `DISCONNECTED`,
`HELD`, pending OFF, `unknown` sensor, terminal too small) and drive each key
through its confirmation, including the typed `FORCE` gate.

## 6. Bench script

`src/bench.ts`, compiled to `dist/bench.js` and **shipped in the image**. Run
it inside the container, against the real devices:

```
docker compose run --rm --no-deps wb-controller node dist/bench.js <command>
```

It reads `/app/config/config.json` (an optional `--config <path>` overrides
that, for a laptop). It uses the real adapters and nothing else. It is not
part of the service. Audio can only be tested on the Linux host, not on macOS.

| Command                                    | Does                                                           | Safe while the service runs?                  |
| ------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------- |
| `sensors`                                  | Prints S1/S2/S3 live. Walk a vehicle or wave a hand over each. | Yes (read-only)                               |
| `led <side> <text>` / `led <side> --clear` | Writes the sign                                                | Yes                                           |
| `audio <side>`                             | Plays the move-forward clip                                    | Yes                                           |
| `barrier <left\|right>`                    | One pulse. Confirms which arm moves.                           | **No.** Refuses unless the service is stopped |
| `kiosk <number>`                           | Sends a number to the kiosk                                    | **No.** Same rule                             |

Rules: `barrier` and `kiosk` first probe `GET http://wb-controller:<http.port>/health`
over the compose network (the service name is the compose service name) and
refuse if the service answers. `barrier` also asks for typed confirmation
because it moves a real arm. The
bench's `barrier` uses the same adapter, so it also forces OFF afterwards. The
bench is the answer to the missing `/reset`-style tools (see
[04 §8](04-architecture.md)).

## 7. Site commissioning checklist

Run once per site, in order. Record the results in the handover note. Every
**ASSUMED** item in [11](11-open-questions.md) is closed here.

1. `sensors`: S1, S2, S3 each toggle the right channel. Fix addresses or remove
   a dead end sensor from `sensors.ends`. Test the longest and the shortest
   legal truck and record whether S2 stays high (Q11).
2. ADAM output safety: record the shortest `barrier.pulseMs` that works (step
   3), because ADAM cannot fall back to OFF without the PC. Pull the PC's power
   during a test pulse once and confirm the boot reset forces OFF on restart.
3. `barrier left` / `barrier right` (service stopped): correct arm moves and
   closes by itself. Record what a pulse does to an arm that is up, closing, or
   held by the IR beam. Try `barrier.pulseMs` 500 / 1000 / 2000 and note the
   minimum that works.
4. `led left` / `led right`: right sign shows the text. Confirm `led.left` /
   `led.right` in `config.json` match the physical signs.
5. `audio left` / `audio right`: right speaker plays "aage badho". **Reboot the
   host and run both again** to confirm the card pinning held.
6. `kiosk TEST123` (service stopped): the kiosk receives it. Confirm the
   callback body is the `message` shape (Q5), and that the number it echoes is
   the one we pushed, including leading zeros and the placeholder `0000` (Q2).
   (Known already: it sends no token and ignores a `409`.)
7. `/vehicle-pass` from a third host returns `403`. From the kiosk it does not.
8. Dry run with ANPR pointed at the controller, empty platform. **Replay
   rear-plate reads and re-reads from the real camera** and check the guards
   (Q6). Confirm ANPR's HTTP timeout is at least 8 s and that it re-sends
   as described in [05 §2](05-api-contracts.md).
9. Live run with one truck from each side. Check the barrier closes within
   about 2 s after the truck passes (no tailgating).
10. Pull the network cable on ADAM during a cycle. Expect, per
    [07 §3](07-failure-modes.md): `position_timeout` after 180 s while
    positioning, or `clear_timeout` and a release while clearing. Reconnect the
    cable and confirm the next cycle works without a restart.
11. Unplug the LED and the speaker: cycles still complete.
12. Restart the container during a cycle and confirm the next vehicle is
    refused until the platform is clear and that both barrier coils were
    forced OFF at boot.
13. `docker stop` during a pulse: both coils read OFF afterwards.
14. Make the kiosk slow past 300 s, then let the operator finish the weighment
    late: the truck is released (late pass).
15. Shared lane (Q14): with a cycle running and a test vehicle waiting on the
    far side, confirm the stop line or signal holds it until the exit
    barrier has closed. Confirm the site rule is written down.
16. TUI basics (13): from the host, `./wb-tui` shows live sensors that match the
    platform. Walk a hand over each sensor and watch S1, S2, S3 change. Kill the
    TUI mid-cycle and confirm the cycle is unaffected. Stop the container and
    confirm `DISCONNECTED`, then recovery by itself. Check the screen over SSH
    at 100 × 30.
17. Device keys: `L`, `R`, `B` open the right barriers (note which side moves).
    `T` writes and clears each LED. `S` plays each speaker. `K` during a pulse
    leaves both coils OFF.
18. Cycle keys with a test truck: `X` in the middle of a weighment frees the
    lock and the next vehicle is admitted once the sensors are low. `F` lets a
    truck out unweighed. `H` makes ANPR get `409` and the running cycle still
    finishes. `G` clears the cooldown and the recent list.
19. Emergency: with a cycle running, `E` sets hold, resets the cycle and opens
    both barriers. Record how long it takes. Confirm the site's own manual
    release still works with the PC switched off.
