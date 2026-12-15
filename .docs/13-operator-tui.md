# 13 — Operator TUI and Admin API

A terminal UI for the person on site. It shows what the controller is doing
and lets them act in an emergency. It is the answer to the old "no operator
override" non-goal ([01 §4](01-overview-and-scope.md), Q12 in
[11](11-open-questions.md)).

Diagrams: draw.io page 8 (screen layout), page 9 (action flow), page 7
(architecture, now with the admin server).

Decisions confirmed by the product owner:

| ID  | Decision                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------- |
| D8  | The TUI runs **on the controller host** (SSH or console) through `docker compose exec`. It is not reachable from the LAN. |
| D9  | The `HELD` flag is **not persisted**. A restart returns to `RUNNING` (D4 holds). The boot log says so.                    |

## 1. Shape of the solution

```
 Operator on the host
   └─ ./wb-tui   =   docker compose exec -it wb-controller node dist/tui.js
            │   HTTP/JSON over a Unix socket  /run/wb/admin.sock
            ▼
 ┌─ controller process ──────────────────────────────────────────────────┐
 │  Fastify #1  TCP :8000     ANPR + kiosk + /health      (unchanged)    │
 │  Fastify #2  unix socket   /admin/*                    (TUI only)     │
 │         └─► OperatorService ─► CycleCoordinator, BarrierController,    │
 │                                LedDisplay, AudioPlayer, Metrics        │
 └────────────────────────────────────────────────────────────────────────┘
```

- The TUI is a **separate client process** from the same image
  (`dist/tui.js`). If it crashes, the controller does not notice.
- **No network exposure and no token.** The socket is created at boot at
  `/run/wb/admin.sock` with mode `0600`, owned by the container user. Being
  able to run `docker exec` on the host is the login. Anyone in the host's
  `docker` group is already root-equivalent, which is the accepted trust level.
- The socket path is a **constant in code**, not config. The service still
  reads no environment variables and takes no command-line flags
  ([06](06-configuration.md)). The TUI and the bench are separate programs and
  may have their own flags (`--readonly`).
- Reuse over invention: the admin server is a second Fastify instance with the
  same zod, error shape (`{ "error": "<code>" }`) and logger as the public one.
- The admin server is **not** the "status endpoint for ANPR" that D1 and D2
  rejected. ANPR cannot reach it.
- The TUI **polls**. No streaming protocol: `GET /admin/status` every 500 ms,
  `GET /admin/events?after=<seq>` for the log tail, `GET /admin/stats` every
  2 s. A lost socket shows `DISCONNECTED` in red and reconnects by itself.
- Several TUIs can run at once. The controller serialises their actions like
  any other caller.

## 2. Screen

Minimum terminal size 100 × 30. Below that the TUI shows "terminal too small".

```
┌ WB-01 ──── RUNNING ── ADAM ● online ── relays safe ── uptime 3d 04:12 ── 14:32:07 ┐
│ CYCLE                              │ SENSORS               DEVICES                 │
│ AWAITING_WEIGHMENT LEFT · MH12AB1234│ S1 ○ low              Barrier L idle  R idle  │
│ Waiting for the weighment          │ S2 ● HIGH  12 s       LED   L ✓ 3s   R ✓ 40s  │
│ elapsed 1:42 · 3:18 left to weigh  │ S3 ○ low              Audio L ✓ 3s   R –      │
│ steps ▓▓▓▓▓░░ 5 of 7               │ read age 0.1 s        Kiosk ✓ last 1.2 s      │
├────────────────────────────────────┴───────────────────────────────────────────────┤
│ GUARDS  cooldown 0s │ recent: MH12CD5678 (4:12 left) │ late-pass: none             │
├ PERFORMANCE (since process start) ─────────────────────────────────────────────────┤
│ cycles 41  ✓ 38  ✗ 3 (weighment_timeout 2, vehicle_left 1)  replies 202×41        │
│ avg total 6:41 │ position 0:34 │ weighment 4:50 │ clear 0:52 │ p95 total 9:12      │
│ last 10: 6:12✓ 7:01✓ 5:48✓ 3:00✗ …                    (only on a tall terminal)  │
├ messages (only when something needs attention) ────────────────────────────────────┤
│ ✗ ADAM unreachable: check its power and network cable. Sensors and barriers are down.│
├ EVENTS (live)  filter: all   Open LEFT: pulse ok ──────────────────────────────────┤
│ 14:31:59 info  Kiosk reported the weighment: pass                                  │
│ 14:32:03 warn  RIGHT LED sign did not answer: check its power, cable and IP        │
├────────────────────────────────────────────────────────────────────────────────────┤
│ [L]open L [R]open R [B]both [X]reset [F]force finish [E]EMERGENCY [H]hold [K]relays OFF│
│ [G]guards [T]LED [S]speaker [/]filter [P]pause [?]help [Q]quit                      │
└────────────────────────────────────────────────────────────────────────────────────┘
```

### Panes

| Pane        | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Source |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Header      | `weighbridgeId`, mode `RUNNING` / `HELD` (red) / `SHUTTING_DOWN`, ADAM online or offline, relays safe or **pending OFF** (red, with the coils), uptime, wall clock, `DISCONNECTED` banner                                                                                                                                                                                                                                                                | status |
| Cycle       | Always four lines. Running: state, side, vehicle number; the state in words; elapsed, the **active deadline and its time left** (to stop, to weigh, to leave), kiosk push attempt; step bar. Idle: `No cycle running`, **`VEHICLE ON THE PLATFORM (S3 high 10m)`** (yellow) when any position sensor is high, otherwise "Platform clear" or "Platform state unknown"; what the controller is waiting for (ANPR, cooldown, hold); the last abort in words | status |
| Messages    | Plain-language problems with what to do, most urgent first (see §2.2). Includes the watchman problems from `status.watchman` ([16](16-watchman.md)) and a note that the booms must stay off while an end sensor is ignored. Not drawn when nothing needs attention. If they do not fit, the last line says "… and N more"                                                                                                                                | status |
| Sensors     | S1, S2, S3 each `high` / `low` / `unknown` with the time since the last change, plus the age of the read. `unknown` is yellow, never drawn as low                                                                                                                                                                                                                                                                                                        | status |
| Devices     | Barrier per side (idle or pulsing), LED and audio per side (last result and age), kiosk (last push result and age)                                                                                                                                                                                                                                                                                                                                       | status |
| Guards      | Cooldown remaining, recent list (number and time left), late-pass memory (number, time left)                                                                                                                                                                                                                                                                                                                                                             | status |
| Performance | Counts, abort reasons, admission counters, averages and p95 per phase, last 10 cycles with a detail view (`Enter`)                                                                                                                                                                                                                                                                                                                                       | stats  |
| Events      | The latest log events told in words (an unknown event stays raw), colour by level, filterable by level, event name, field value or the words shown (case does not matter), pausable. The result of the last action is shown on the title line                                                                                                                                                                                                            | events |
| Action bar  | Keys. A key is greyed when the current state does not allow it (the server is still the authority)                                                                                                                                                                                                                                                                                                                                                       | status |

### 2.1 Layout rules (the terminal has a fixed height)

Ink redraws by erasing the lines it drew last. It cannot erase lines that
have scrolled off the top, so a frame as tall as the terminal leaves copies
of the header piled up on the screen. The rules:

1. The frame is always **shorter than the terminal** (at least one row free).
   Every pane has a known height; only the events list and the messages box
   are flexible (`src/tui/layout.ts`).
2. A **dialog replaces the events and the key list**. Help and the last cycles
   **replace the whole dashboard**. Nothing is drawn below the dashboard.
3. The result of an action (and "working …") is shown on the events title
   line, so it adds no row.
4. Below 100 × 30 only "terminal too small" is shown, any open dialog is
   closed and only `q` works.
5. The performance pane drops its "last 10" line below 40 rows.
6. Resizing is left to Ink (it clears the screen when the width shrinks).

### 2.2 Messages

`src/tui/guidance.ts` holds every sentence: the state words, abort and
refusal reasons, the event sentences, and `attention(status)`, which builds
the message list. A sentence says what is wrong, what it means for the
operator and, when there is one, the key to press. Every event of a cycle
has a sentence, so an abort reads `Cycle STOPPED for MH12AB1234 after 161 s:
the truck left before weighing`. Only an event that has no sentence is shown
raw. Examples:

| Situation                     | Message                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| ADAM offline                  | ADAM unreachable: check its power and network cable. Sensors and barriers are down.          |
| Relay guard on                | A barrier relay may still be ON (16). New trucks are refused. Press K to force it OFF.       |
| Vehicle on the platform, idle | Vehicle on the platform (S3): new trucks are refused until it leaves.                        |
| Same, over 2 minutes          | S3 has read HIGH for 10m with no cycle. If the platform is empty, check or clean the sensor. |
| LED, speaker or kiosk failed  | RIGHT LED sign did not answer (4s ago): check its power, cable and IP. Press T to test.      |
| Controller not reachable      | Lost contact with the controller: what is shown is the last data received.                   |

The message never claims more than the controller reported: "did not answer"
for a failed TCP connect, never "is broken".

### Performance numbers

- **In memory since process start.** A restart resets them (D4). For history
  use `docker logs`.
- The last **200 cycle records** are kept
  (`cycleId`, number, side, outcome, reason, `forced`, total and per-phase
  durations). Averages and p95 are computed over them.
- Phases: `admission`, `openEntry`, `position`, `kioskPush`, `weighment`,
  `openExit`, `clear`. They match the steps in [03 §4](03-cycle-flow.md).
- Admission counters: `accepted`, `idempotent`, and `409` by internal
  `RejectReason`. (`400`, `401`, `403`, `503` are counted per route.)
- Device counters: per ADAM read, ADAM write, LED, audio and kiosk: successes,
  failures, last latency, last error. They come from decorators around the
  ports (see §6).

## 3. Actions

Every action asks for confirmation. `y` confirms, anything else cancels. A
destructive action asks for a typed word. Every action is logged as
`operator_action` with `{action, operator, args, result, cycleId}`.

| Key                    | Action                                                     | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `L` / `R`              | **Open the left / right barrier** (one pulse)              | Allowed at any time, including during a cycle. It does **not** take the cycle lock. Pulses on the same coil are serialised, a second request waits for the first. The sensors still gate the next admission.                                                                                                                                                                                                                                                                                                              |
| `B`                    | **Open both barriers**                                     | Two pulses one after the other, with a result for each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `X`                    | **Reset cycle**                                            | Aborts the active cycle with reason `operator_reset`: log, free the lock, fire the entry LED clear. **Never moves a barrier.** Does **not** write `lastReleaseAt`, so the next vehicle is not delayed by the cooldown (the sensors still gate it). Does not add the number to the recent list. A pulse in progress finishes first. It does **not** store late-pass memory (the operator decided, so no automatic release follows). During `ADMITTING` the answer is `409 admitting` (that state lasts about 3 s at most). |
| `F`                    | **Force finish**                                           | Valid in `AWAITING_POSITION`, `SENDING_TO_KIOSK`, `AWAITING_WEIGHMENT`. Skips the remaining waits and runs steps 5–7 ([03 §4](03-cycle-flow.md)) with the "platform empty" check turned off. The cycle completes, so the number **is** added to the recent list (it stops a rear-plate ghost). Needs the typed word `FORCE`, because the truck leaves unweighed. Logged as `operator_forced`.                                                                                                                             |
| `O`                    | **Skip** (needs `queue.enabled`)                           | Acts on the truck being served, else the first in line: resets its cycle if it has one, drops it from the list and refuses the plate for `queue.skipBlockS`. `stale_entry` if it is gone. Normal confirm.                                                                                                                                                                                                                                                                                                                 |
| `N`                    | **Call next** (needs `queue.enabled`)                      | Starts the first in line now, past the handover and side-change waits. Only with no cycle. If S2 reads HIGH it needs the typed word `FORCE` and the cycle then waits for a fresh rise. `no_waiting` if nobody is there.                                                                                                                                                                                                                                                                                                   |
| `E`                    | **EMERGENCY**                                              | One server-side macro, so it finishes even if the TUI dies: (1) set `HELD`; (2) reset the active cycle (if it is in `ADMITTING`, wait for it first); (3) open **both** barriers. Red dialog, confirm with `y`.                                                                                                                                                                                                                                                                                                            |
| `H`                    | **Hold / resume** admissions                               | While held, ANPR gets `409` (internal reason `held`). A running cycle finishes normally. A retry for the active vehicle still gets its idempotent `202`. A late pass still works. The state is **not** persisted (D9).                                                                                                                                                                                                                                                                                                    |
| `K`                    | **Force both relays OFF**                                  | Puts both coils in `pendingOff`. The relay guard writes OFF until each is acknowledged. The header shows "pending OFF" until then. A pulse in progress is cut short.                                                                                                                                                                                                                                                                                                                                                      |
| `G`                    | **Reset guards**                                           | Clears the cooldown and the recent list. A second prompt offers to clear the late-pass memory too. Warns that clearing it removes the automatic way out for a trapped truck.                                                                                                                                                                                                                                                                                                                                              |
| `T`                    | **LED: write text or clear**, per side                     | Up to 20 characters, trimmed. Low risk. A running cycle's own `clear` will blank it again at release.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `S`                    | **Play the "aage badho" prompt**, per side                 | Checks the speaker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/`, `P`, `Enter`, `?` | Filter the log, pause the log, open the cycle detail, help | Read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Q`                    | Quit                                                       | Does nothing to the controller.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Not built (YAGNI and safety):

- Runtime ignoring of a sensor. In an emergency that is dangerous. Use
  `sensors.ends` in `config.json` and a restart.
- Config editing, hot reload, restart or stop of the service.
- Any network access to the admin API.
- Closing barriers (still impossible, D7 of [04](04-architecture.md) and Q1).

### Action rules in the order they are applied (server side)

1. `503 shutting_down` for every `POST` during shutdown.
2. `X-Operator` header present and valid (1–32 characters of
   `A–Z a–z 0–9 space . _ -`), else `400`.
3. Body valid, else `400`.
4. For `X`, `F` and the cycle detail: the `cycleId` in the request must be the
   active cycle's, else `409 stale_cycle`. An action aimed at the cycle you saw
   a second ago can never hit the next one.
5. State rules (`no_active_cycle`, `not_allowed_in_state`, `admitting`).
6. Do it, log `operator_action`, answer.

## 4. Admin API (Unix socket)

Not a public contract. The client and the server share the zod schemas in
`src/admin-contract/` and refuse to talk if `apiVersion` differs. All responses
use the usual error shape.

| Method and path                           | Body                                          | Answer                                                                                            |
| ----------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /admin/status`                       | —                                             | Snapshot (below)                                                                                  |
| `GET /admin/stats`                        | —                                             | Counters, averages, p95, last 200 cycle records                                                   |
| `GET /admin/events?after=<seq>&limit=<n>` | —                                             | `{ events: [{seq, ts, level, event, fields}], lastSeq }`. The ring holds the last **500** events. |
| `POST /admin/barrier/open`                | `{ side }`                                    | `{ result: "ok" \| "fault" }`                                                                     |
| `POST /admin/barrier/open-both`           | —                                             | `{ left, right }` results                                                                         |
| `POST /admin/relays/off`                  | —                                             | `{ pending: ["16","17"] }`                                                                        |
| `POST /admin/cycle/reset`                 | `{ cycleId }`                                 | `{ ok: true }`                                                                                    |
| `POST /admin/cycle/force-finish`          | `{ cycleId }`                                 | `{ ok: true }`                                                                                    |
| `POST /admin/admission/hold`              | `{ held: boolean }`                           | `{ mode }`                                                                                        |
| `POST /admin/guards/reset`                | `{ cooldown, recent, lateWindow }` (booleans) | `{ ok: true }`                                                                                    |
| `POST /admin/led`                         | `{ side, text }` (empty text clears)          | `{ ok }`                                                                                          |
| `POST /admin/audio`                       | `{ side }`                                    | `{ ok }`                                                                                          |
| `POST /admin/emergency`                   | —                                             | `{ held, cycleReset, left, right }`                                                               |

Error codes: `invalid_request`, `stale_cycle`, `no_active_cycle`,
`not_allowed_in_state`, `admitting`, `shutting_down`, `internal`.

All `POST`s need `X-Operator`. A `POST` that drives hardware has a 15 s server
budget (a pulse is about 2 s, and `open-both` is two).

### `GET /admin/status`

```json
{
  "apiVersion": 1,
  "weighbridgeId": "WB-01",
  "version": "0.1.0",
  "uptimeS": 262320,
  "mode": "RUNNING",
  "adam": { "online": true, "lastOkAgeMs": 120, "relaySafe": true, "pendingOff": [] },
  "sensors": {
    "readAgeMs": 100,
    "values": { "S1": "low", "S2": "high", "S3": "low" },
    "sinceChangeMs": { "S1": 90000, "S2": 12000, "S3": 90000 }
  },
  "cycle": {
    "cycleId": "…",
    "state": "AWAITING_WEIGHMENT",
    "side": "LEFT",
    "number": "MH12AB1234",
    "elapsedMs": 102000,
    "deadline": { "kind": "weighment", "remainingMs": 198000 },
    "kioskAttempt": 1,
    "operatorRequest": null
  },
  "guards": {
    "cooldownRemainingMs": 0,
    "recent": [{ "number": "MH12CD5678", "remainingMs": 252000 }],
    "lateWindow": null,
    "lastAbort": { "reason": "weighment_timeout", "ageMs": 3600000 }
  },
  "devices": {
    "barrier": { "LEFT": "idle", "RIGHT": "idle" },
    "led": { "LEFT": { "ok": true, "ageMs": 3000 }, "RIGHT": { "ok": true, "ageMs": 40000 } },
    "audio": { "LEFT": { "ok": true, "ageMs": 3000 }, "RIGHT": null },
    "kiosk": { "ok": true, "ageMs": 1200 }
  }
}
```

Sensors are served from the last sample. If it is older than 400 ms the status
call triggers **one** read (single attempt), so any number of TUIs share about
two ADAM reads a second. An unreadable sensor is `"unknown"`.

## 5. Changes to the core (small, explicit)

| Where                                 | Change                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AbortReason`                         | adds `operator_reset`                                                                                                                                                                            |
| `RejectReason`                        | adds `held`                                                                                                                                                                                      |
| Admission ([03 §2](03-cycle-flow.md)) | new check 3b (held, `409`) after the active-cycle check, so an idempotent `202` and a late pass still work while held                                                                            |
| Cycle object                          | `operatorRequest: 'reset' \| 'force' \| null`. Every wait loop and the kiosk retry loop check it, next to the deadline and the shutdown signal. A pulse in progress is **not** interrupted by it |
| `BarrierController`                   | `open()` serialises per coil. New `forceOff()` puts both coils in `pendingOff` and starts the guard                                                                                              |
| `CycleCoordinator`                    | `resetCycle`, `forceFinish`, `setHeld`, `clearGuards`, `emergency`                                                                                                                               |
| `OperatorService` (new, application)  | Validates and runs the actions in §3. No I/O of its own                                                                                                                                          |
| `Metrics` (new, application)          | Last 200 cycle records, admission counters, device counters, ADAM online state                                                                                                                   |
| Logger adapter                        | Also writes every event to a 500-entry ring (`infrastructure/logging/event-ring.ts`)                                                                                                             |
| Composition root                      | Wraps `LedDisplay`, `AudioPlayer`, `KioskClient`, `PlatformSensors` and `BarrierController` in small metering decorators                                                                         |

Nothing in the normal cycle changes. With the TUI never opened, the system is
exactly the one described in 03.

## 6. Code layout (additions)

```
src/
├─ admin-contract/        zod schemas + types shared by server and TUI (imports nothing else)
├─ application/
│  ├─ operator-service.ts
│  ├─ metrics.ts
│  └─ metered/            decorators: led, audio, kiosk, sensors, barrier
├─ infrastructure/
│  ├─ admin/              second Fastify, unix socket, routes
│  └─ logging/event-ring.ts
└─ tui/                   Ink app, built to dist/tui.js
   ├─ main.tsx   api-client.ts (node:http, socketPath)   use-poll.ts
   ├─ panes/     header, cycle, sensors, devices, guards, performance, events
   └─ actions/   key map, confirm dialog, typed-word dialog, help
```

Import rules (lint): `tui` may import `admin-contract` and Ink/React only, never
`domain`, `application` or `infrastructure`. `admin-contract` imports nothing.
`infrastructure/admin` imports `application`, `admin-contract`.

Library: **Ink** (React for terminals), pinned. It is a **runtime**
dependency because `dist/tui.js` ships in the image. The TUI reads the terminal
size and `TERM` as any terminal program does. Those are the user's terminal,
not service configuration.

## 7. Safety properties

- A manual action goes through the **same** barrier controller, relay guard and
  mutexes as a cycle. It cannot leave a relay energised.
- Opening a barrier by hand is the one deliberate "open blind". The operator
  decides, and the sensors protect only what comes next.
- `X` and `F` carry a `cycleId`, so a stale screen cannot act on the next
  vehicle (§3 rule 4).
- The admin socket answers `503` to every `POST` during shutdown.
- Every action is attributable (`X-Operator`) in the log. The TUI asks for the
  operator name once at start.
- The TUI holds no state the controller needs. Closing it, or losing the
  socket, changes nothing.
- Admin calls never hold the cycle lock longer than the action itself.

## 8. Emergency situations and the key to use

| Situation                                                            | Do                                                                                     |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Truck trapped, kiosk dead, entry and exit closed                     | `F` (force finish) if a cycle is active, else `L` or `R` to open the exit side by hand |
| Cycle stuck and the lock is not freeing                              | `X`                                                                                    |
| Barrier relay stuck energised or header shows "pending OFF"          | `K`                                                                                    |
| Open everything fast (fire, medical, crush risk)                     | `E`                                                                                    |
| Stop new vehicles for maintenance without stopping the running cycle | `H`                                                                                    |
| Ghost cycle after a rear-plate read, or a wrong cooldown             | `X`, then `G`                                                                          |
| A truck on the platform after a restart, nobody weighing it          | `L` or `R` to let it out, then it is cleared by sensors                                |
| Check a device                                                       | `T` (LED), `S` (speaker)                                                               |

The site's own **manual or key-switch barrier release stays a prerequisite**
([01 §8](01-overview-and-scope.md)). The TUI depends on the PC, ADAM and the
host being alive. When they are not, only the site release works.

## 9. Testing

- `OperatorService` and coordinator additions: unit tests with the existing
  fakes. Scenarios in [09 §3](09-testing-strategy.md) (46–65).
- Admin routes: Fastify `inject()` over the same app factory, no socket needed.
  One test also binds a real temporary Unix socket to prove the client path.
- TUI: render tests with `ink-testing-library` against fixed status and stats
  snapshots, including `DISCONNECTED`, `HELD`, pending OFF, and a small
  terminal. Key-handling tests for each confirmation flow and the typed-word
  gate. `test/tui/layout.test.tsx` checks that the dashboard and every dialog
  stay shorter than the terminal at 100 × 30, 34 and 40 rows in four states
  (running, idle, vehicle on the platform, everything broken), the messages,
  Caps Lock, keys arriving as one chunk, a paste with a newline, and a
  window that shrinks under an open dialog.
- End to end (`npm run test:e2e`, needs `python3` and a build): the real
  `dist/main.js tui` runs in a pseudo-terminal (`test/e2e/term-runner.py`),
  its output goes through a terminal emulator (`@xterm/headless`), and it
  talks to a real controller on a temporary socket with a fake ADAM, LED
  sign and kiosk. It covers start-up, the operator prompt, actions, resize,
  Ctrl-C and a dropped terminal, fast and pasted input, and that no dialog repaints the whole screen or
  stacks the header.
- Site: the TUI section of the commissioning checklist
  ([09 §7](09-testing-strategy.md), steps 16–19).

## 10. Review of the TUI (December 2026)

Reviewed from the keyboard, the terminal, the layout, the polling, the
words and the tests. Each finding has a fix and a test.

| #   | Front           | Finding                                                                                 | Fix                                                                                                          | Test                        |
| --- | --------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------- |
| 1   | Keys            | Caps Lock made `Y` and `L` do nothing                                                   | Single keys and Yes / No / side answers are lower-cased. Typed text is not, and the word `FORCE` stays exact | unit, e2e                   |
| 2   | Keys            | Several keys in one read (a paste, a fast hand) could run an action                     | A chunk of more than one character is ignored in single-key contexts, or cancels a dialog                    | unit, e2e                   |
| 3   | Prompt          | A paste with a newline was never submitted; control characters could reach the LED sign | The text up to the newline is submitted, control characters are dropped                                      | unit, e2e                   |
| 4   | Layout          | A dialog or notice made the frame as tall as the terminal: the header stacked up        | Constant-height layout (§2.1)                                                                                | unit (30, 34, 40 rows), e2e |
| 5   | Size            | Resizing below the minimum left a dialog open that could still act                      | It is closed, only `q` works                                                                                 | unit, e2e                   |
| 6   | Operator prompt | When several lines arrived at once at the "operator name" question, lines were lost     | Reads lines with an async iterator, exit 130 on EOF                                                          | e2e                         |
| 7   | Events          | After a controller restart the numbering began again and the pane stayed empty          | After any failed poll the whole list is read again                                                           | unit                        |
| 8   | Poll            | A hung controller froze a poll for 20 s                                                 | Reads time out at 3 s, actions keep 20 s                                                                     | unit                        |
| 9   | Header          | `DISCONNECTED` did not say why                                                          | The reason is shown next to it                                                                               | unit                        |
| 10  | Filter          | Case-sensitive                                                                          | Case-insensitive, also matches the sentence shown                                                            | e2e                         |
| 11  | Words           | Raw state names, abort reasons and events were hard to act on                           | `guidance.ts` (§2.2)                                                                                         | unit                        |
| 12  | Sensors         | A high position sensor with no cycle looked like "idle"                                 | The cycle pane says `VEHICLE ON THE PLATFORM`, with a message after 2 minutes suggesting the sensor          | unit                        |

Open, accepted:

- The idle TUI redraws the changed lines about twice a second. The clock
  changes every second, so some output is written every second. This is not
  a problem over SSH on the site network.
- Resizing is left to Ink. A window made smaller can leave a few old lines in
  the scrollback; the next redraw is clean.
