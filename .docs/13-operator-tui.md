# 13 — Operator TUI and Admin API

A terminal UI for the person on site. It shows what the controller is doing
and lets them act in an emergency. It is the answer to the old "no operator
override" non-goal ([01 §4](01-overview-and-scope.md), Q12 in
[11](11-open-questions.md)).

Diagrams: draw.io page 8 (screen layout), page 9 (action flow), page 7
(architecture, now with the admin server).

Decisions confirmed by the product owner:

| ID | Decision |
|----|----------|
| D8 | The TUI runs **on the controller host** (SSH or console) through `docker compose exec`. It is not reachable from the LAN. |
| D9 | The `HELD` flag is **not persisted**. A restart returns to `RUNNING` (D4 holds). The boot log says so. |

## 1. Shape of the solution

```
 Operator on the host
   └─ ./wb-tui   =   docker compose exec -it wb-controller node dist/tui.js
            │   HTTP/JSON over a Unix socket  /run/wb/admin.sock
            ▼
 ┌─ controller process ──────────────────────────────────────────────────┐
 │  Fastify #1  TCP :8080     ANPR + kiosk + /health      (unchanged)    │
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
│ AWAITING_WEIGHMENT  LEFT           │ S1 ○ low              Barrier L idle  R idle  │
│ MH12AB1234   cycle 8f3a…           │ S2 ● HIGH  12 s       LED   L ✓ 3s   R ✓ 40s  │
│ elapsed 01:42   weighment 03:18 left│ S3 ○ low             Audio L ✓ 3s   R –      │
│ steps ▓▓▓▓▓▓░░░░ 4 of 7            │ read age 0.1 s        Kiosk ✓ last 1.2 s      │
├────────────────────────────────────┴───────────────────────────────────────────────┤
│ GUARDS  cooldown 0s │ recent: MH12CD5678 (4:12 left) │ late-pass: none             │
├ PERFORMANCE (since process start) ─────────────────────────────────────────────────┤
│ cycles 41  ✓ 38  ✗ 3 (weighment_timeout 2, vehicle_left 1)   202:41  409:327        │
│ avg total 06:41 │ position 0:34 │ weighment 4:50 │ clear 0:52 │ p95 total 9:12      │
│ last 10: 06:12✓ 07:01✓ 05:48✓ 03:00✗ …                                             │
├ EVENTS (live)  level: all ─────────────────────────────────────────────────────────┤
│ 14:31:59 info  vehicle_pass cycle=8f3a weight=41230                                │
│ 14:32:03 warn  led_failed side=RIGHT timeout                                       │
├────────────────────────────────────────────────────────────────────────────────────┤
│ [L]open L [R]open R [B]both [X]reset [F]force finish [E]EMERGENCY [H]hold [K]relays OFF│
│ [G]guards [T]LED [S]speaker [/]filter [P]pause [?]help [Q]quit                      │
└────────────────────────────────────────────────────────────────────────────────────┘
```

### Panes

| Pane | Shows | Source |
|------|-------|--------|
| Header | `weighbridgeId`, mode `RUNNING` / `HELD` (red) / `SHUTTING_DOWN`, ADAM online or offline, relays safe or **pending OFF** (red, with the coils), uptime, wall clock, `DISCONNECTED` banner | status |
| Cycle | State, side, vehicle number, `cycleId`, elapsed, the **active deadline and its remaining time** (position, weighment or clear), kiosk push attempt, step bar. `idle` when no cycle. Also the last abort (reason, age) | status |
| Sensors | S1, S2, S3 each `high` / `low` / `unknown` with the time since the last change, plus the age of the read. `unknown` is yellow, never drawn as low | status |
| Devices | Barrier per side (idle or pulsing), LED and audio per side (last result and age), kiosk (last push result and age) | status |
| Guards | Cooldown remaining, recent list (number and time left), late-pass memory (number, time left) | status |
| Performance | Counts, abort reasons, admission counters, averages and p95 per phase, last 10 cycles with a detail view (`Enter`) | stats |
| Events | The latest log events, colour by level, filterable by level or `cycleId`, pausable | events |
| Action bar | Keys. A key is greyed when the current state does not allow it (the server is still the authority) | status |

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

| Key | Action | Rules |
|-----|--------|-------|
| `L` / `R` | **Open the left / right barrier** (one pulse) | Allowed at any time, including during a cycle. It does **not** take the cycle lock. Pulses on the same coil are serialised, a second request waits for the first. The sensors still gate the next admission. |
| `B` | **Open both barriers** | Two pulses one after the other, with a result for each. |
| `X` | **Reset cycle** | Aborts the active cycle with reason `operator_reset`: log, free the lock, fire the entry LED clear. **Never moves a barrier.** Does **not** write `lastReleaseAt`, so the next vehicle is not delayed by the cooldown (the sensors still gate it). Does not add the number to the recent list. A pulse in progress finishes first. It does **not** store late-pass memory (the operator decided, so no automatic release follows). During `ADMITTING` the answer is `409 admitting` (that state lasts about 3 s at most). |
| `F` | **Force finish** | Valid in `AWAITING_POSITION`, `SENDING_TO_KIOSK`, `AWAITING_WEIGHMENT`. Skips the remaining waits and runs steps 5–7 ([03 §4](03-cycle-flow.md)) with the "platform empty" check turned off. The cycle completes, so the number **is** added to the recent list (it stops a rear-plate ghost). Needs the typed word `FORCE`, because the truck leaves unweighed. Logged as `operator_forced`. |
| `E` | **EMERGENCY** | One server-side macro, so it finishes even if the TUI dies: (1) set `HELD`; (2) reset the active cycle (if it is in `ADMITTING`, wait for it first); (3) open **both** barriers. Red dialog, confirm with `y`. |
| `H` | **Hold / resume** admissions | While held, ANPR gets `409` (internal reason `held`). A running cycle finishes normally. A retry for the active vehicle still gets its idempotent `202`. A late pass still works. The state is **not** persisted (D9). |
| `K` | **Force both relays OFF** | Puts both coils in `pendingOff`. The relay guard writes OFF until each is acknowledged. The header shows "pending OFF" until then. A pulse in progress is cut short. |
| `G` | **Reset guards** | Clears the cooldown and the recent list. A second prompt offers to clear the late-pass memory too. Warns that clearing it removes the automatic way out for a trapped truck. |
| `T` | **LED: write text or clear**, per side | Up to 30 characters, trimmed. Low risk. A running cycle's own `clear` will blank it again at release. |
| `S` | **Play the "aage badho" prompt**, per side | Checks the speaker. |
| `/`, `P`, `Enter`, `?` | Filter the log, pause the log, open the cycle detail, help | Read-only. |
| `Q` | Quit | Does nothing to the controller. |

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

| Method and path | Body | Answer |
|-----------------|------|--------|
| `GET /admin/status` | — | Snapshot (below) |
| `GET /admin/stats` | — | Counters, averages, p95, last 200 cycle records |
| `GET /admin/events?after=<seq>&limit=<n>` | — | `{ events: [{seq, ts, level, event, fields}], lastSeq }`. The ring holds the last **500** events. |
| `POST /admin/barrier/open` | `{ side }` | `{ result: "ok" \| "fault" }` |
| `POST /admin/barrier/open-both` | — | `{ left, right }` results |
| `POST /admin/relays/off` | — | `{ pending: ["16","17"] }` |
| `POST /admin/cycle/reset` | `{ cycleId }` | `{ ok: true }` |
| `POST /admin/cycle/force-finish` | `{ cycleId }` | `{ ok: true }` |
| `POST /admin/admission/hold` | `{ held: boolean }` | `{ mode }` |
| `POST /admin/guards/reset` | `{ cooldown, recent, lateWindow }` (booleans) | `{ ok: true }` |
| `POST /admin/led` | `{ side, text }` (empty text clears) | `{ ok }` |
| `POST /admin/audio` | `{ side }` | `{ ok }` |
| `POST /admin/emergency` | — | `{ held, cycleReset, left, right }` |

Error codes: `invalid_request`, `stale_cycle`, `no_active_cycle`,
`not_allowed_in_state`, `admitting`, `shutting_down`, `internal`.

All `POST`s need `X-Operator`. A `POST` that drives hardware has a 15 s server
budget (a pulse is about 2 s, and `open-both` is two).

### `GET /admin/status`

```json
{
  "apiVersion": 1, "weighbridgeId": "WB-01", "version": "0.1.0",
  "uptimeS": 262320, "mode": "RUNNING",
  "adam": { "online": true, "lastOkAgeMs": 120, "relaySafe": true, "pendingOff": [] },
  "sensors": { "readAgeMs": 100, "values": { "S1": "low", "S2": "high", "S3": "low" },
               "sinceChangeMs": { "S1": 90000, "S2": 12000, "S3": 90000 } },
  "cycle": { "cycleId": "…", "state": "AWAITING_WEIGHMENT", "side": "LEFT",
             "number": "MH12AB1234", "elapsedMs": 102000,
             "deadline": { "kind": "weighment", "remainingMs": 198000 },
             "kioskAttempt": 1, "operatorRequest": null },
  "guards": { "cooldownRemainingMs": 0,
              "recent": [{ "number": "MH12CD5678", "remainingMs": 252000 }],
              "lateWindow": null, "lastAbort": { "reason": "weighment_timeout", "ageMs": 3600000 } },
  "devices": { "barrier": { "LEFT": "idle", "RIGHT": "idle" },
               "led": { "LEFT": { "ok": true, "ageMs": 3000 }, "RIGHT": { "ok": true, "ageMs": 40000 } },
               "audio": { "LEFT": { "ok": true, "ageMs": 3000 }, "RIGHT": null },
               "kiosk": { "ok": true, "ageMs": 1200 } }
}
```

Sensors are served from the last sample. If it is older than 400 ms the status
call triggers **one** read (single attempt), so any number of TUIs share about
two ADAM reads a second. An unreadable sensor is `"unknown"`.

## 5. Changes to the core (small, explicit)

| Where | Change |
|-------|--------|
| `AbortReason` | adds `operator_reset` |
| `RejectReason` | adds `held` |
| Admission ([03 §2](03-cycle-flow.md)) | new check 3b (held, `409`) after the active-cycle check, so an idempotent `202` and a late pass still work while held |
| Cycle object | `operatorRequest: 'reset' \| 'force' \| null`. Every wait loop and the kiosk retry loop check it, next to the deadline and the shutdown signal. A pulse in progress is **not** interrupted by it |
| `BarrierController` | `open()` serialises per coil. New `forceOff()` puts both coils in `pendingOff` and starts the guard |
| `CycleCoordinator` | `resetCycle`, `forceFinish`, `setHeld`, `clearGuards`, `emergency` |
| `OperatorService` (new, application) | Validates and runs the actions in §3. No I/O of its own |
| `Metrics` (new, application) | Last 200 cycle records, admission counters, device counters, ADAM online state |
| Logger adapter | Also writes every event to a 500-entry ring (`infrastructure/logging/event-ring.ts`) |
| Composition root | Wraps `LedDisplay`, `AudioPlayer`, `KioskClient`, `PlatformSensors` and `BarrierController` in small metering decorators |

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

| Situation | Do |
|-----------|----|
| Truck trapped, kiosk dead, entry and exit closed | `F` (force finish) if a cycle is active, else `L` or `R` to open the exit side by hand |
| Cycle stuck and the lock is not freeing | `X` |
| Barrier relay stuck energised or header shows "pending OFF" | `K` |
| Open everything fast (fire, medical, crush risk) | `E` |
| Stop new vehicles for maintenance without stopping the running cycle | `H` |
| Ghost cycle after a rear-plate read, or a wrong cooldown | `X`, then `G` |
| A truck on the platform after a restart, nobody weighing it | `L` or `R` to let it out, then it is cleared by sensors |
| Check a device | `T` (LED), `S` (speaker) |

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
  gate.
- Site: the TUI section of the commissioning checklist
  ([09 §7](09-testing-strategy.md), steps 16–19).
