# 01 — Overview and Scope

## 1. Purpose

Drive the weighbridge hardware through one weighment cycle at a time, safely,
without human involvement in the normal case.

## 2. Actors

| Actor                                               | Role                                                                              | Talks to the controller via                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **ANPR service**                                    | Detects the vehicle, validates it with the backend, decides _which number_ to use | `POST /api/v1/vehicles` (inbound)                                                       |
| **Kiosk** (weighbridge terminal and ticket printer) | Receives the number, weighs, prints, reports back                                 | Controller `POST`s to the kiosk URL (outbound); kiosk `POST`s `/vehicle-pass` (inbound) |
| **ADAM I/O module**                                 | Two relay outputs (barriers) and the position-sensor inputs                       | Modbus TCP (outbound)                                                                   |
| **LED signs** (left, right)                         | Show the vehicle number                                                           | Telnet text (outbound)                                                                  |
| **Speakers** (left, right)                          | Play "aage badho"                                                                 | Default audio output of the Linux host, `aplay` (outbound)                              |
| **Operator** (person on site)                       | Watches the controller, acts in an emergency                                      | The TUI on the controller host, over a local Unix socket ([13](13-operator-tui.md))     |

### Who talks to whom (fixed rule)

```
ANPR ──► Controller ──► Kiosk
              ▲           │
              └───────────┘   (kiosk calls back /vehicle-pass)
```

- **ANPR talks only to the controller.** It never touches a barrier, LED,
  speaker, sensor or the kiosk.
- **The controller talks to the kiosk** (pushes the number) and to the
  hardware.
- **The kiosk talks only to the controller** (`/vehicle-pass`).
- The controller never calls ANPR. ANPR learns outcomes only from the status
  code of its own request.

## 3. In scope

1. Accept one vehicle at a time from ANPR, or refuse it.
2. Open the barrier on the side the vehicle comes from.
3. Show the vehicle number on that side's LED and play the move-forward
   prompt on that side's speaker.
4. Watch the position sensors until the vehicle is parked.
5. Send the vehicle number to the kiosk.
6. Wait for the kiosk's "weighment done" callback.
7. Open the barrier on the opposite side.
8. Wait for the platform to clear, blank the LED, release the lock.
9. Abort safely on any failure and always release the lock.
10. Never leave a barrier relay energised, including after a crash.
11. Release a truck trapped after a failed or late weighment when the kiosk
    finally confirms it (late pass).
12. Log every step as structured JSON.
13. Let an operator on the controller host watch live status and performance,
    and take manual actions (open a barrier, reset the cycle, hold admissions,
    emergency open) through a terminal UI ([13](13-operator-tui.md)).

## 4. Out of scope (non-goals)

| Not done here                                              | Who does it                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Camera capture, plate detection, OCR                       | ANPR                                                                                                                |
| Backend / trip validation, the "0000 default number" rule  | ANPR                                                                                                                |
| Queueing of waiting vehicles                               | ANPR (it keeps retrying)                                                                                            |
| Exposing "ready / busy" state                              | Nobody. ANPR learns it by trying                                                                                    |
| Persistence, database, history, dashboard                  | Nobody in v1                                                                                                        |
| Weight capture, ticket printing                            | Kiosk                                                                                                               |
| Closing barriers                                           | The site's own barrier controller (ground loop / IR beam)                                                           |
| Network or web operator UI, remote access to the admin API | Nobody. The TUI is host-local only (D8). The site still needs its own manual or key-switch barrier release (see §8) |
| Persisted history, charts beyond the last 200 cycles       | Nobody. Use `docker logs`                                                                                           |
| Reporting "aborted" back to ANPR                           | Nobody. ANPR keeps re-sending while the vehicle is in view ([05 §2](05-api-contracts.md))                           |
| Multi-weighbridge support                                  | Nobody. One weighbridge per controller instance                                                                     |

## 5. Decisions already made (confirmed by the product owner)

| ID  | Decision                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | The controller **does not queue**. ANPR keeps sending a vehicle. The controller accepts it only when ready and answers `409` otherwise.            |
| D2  | The controller **does not expose a ready state**. No `GET /ready`. `409` is the only signal. Keep it as dumb as possible.                          |
| D3  | Speakers use the **default audio output of the Linux host**. The container gets `/dev/snd`. No device names are configured.                        |
| D4  | **No persistence.** All state is in memory. A restart forgets everything. The platform sensors are the safety net (see [07](07-failure-modes.md)). |
| D5  | **The kiosk does not change.** It calls `POST /vehicle-pass` with the vehicle number. The controller finds the active cycle by that number.        |
| D6  | Queue ordering across sides is **not relevant** to this service.                                                                                   |
| D7  | Strict TypeScript on Node.js, Docker container, hardware only. Code follows SOLID, KISS, YAGNI.                                                    |
| D8  | The operator **TUI runs on the controller host** (SSH or console) via `docker compose exec`, over a Unix socket. Not reachable from the LAN.       |
| D9  | The operator `HELD` flag is **not persisted**. A restart returns to `RUNNING`.                                                                     |

## 6. How SOLID, KISS and YAGNI apply here

These are the review rules for every future pull request. Details and the
per-principle mapping are in [04-architecture.md](04-architecture.md).

- **KISS.** One lock, one active cycle, one linear async workflow. No
  state-machine library, no event bus, no DI container, no database.
- **YAGNI.** If a feature is not in section 3, it is not built. The
  explicit "not built" list is in [04-architecture.md §8](04-architecture.md).
- **SOLID.** The workflow depends on seven tiny interfaces (ports). Each device
  has one adapter. Swapping a device means writing one new adapter and
  changing one line in `main.ts`.

## 7. Glossary

| Term                       | Meaning                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| **Side**                   | `LEFT` or `RIGHT`. The side the vehicle **arrives from**.                                |
| **Entry side / exit side** | Entry = the side given by ANPR. Exit = the opposite side.                                |
| **Cycle**                  | One weighment of one vehicle, from admission to release.                                 |
| **Lock**                   | The single `activeCycle` slot. Free = no cycle running.                                  |
| **Platform clear**         | Every _enabled_ position sensor reads low.                                               |
| **Positioned**             | The middle sensor stays high for `cycle.positionStableMs`.                               |
| **Vehicle number**         | The string ANPR sends. Shown as given on the LED and kiosk. Compared in normalised form. |
| **Abort**                  | A cycle ends early. The lock is always released. Barriers are never closed by us.        |

## 8. Success criteria

- Two vehicles posted at once: exactly one gets `202`, the other `409`.
- The **entry** barrier never opens toward a platform that sensors report
  occupied or cannot read. (The exit barrier opens after a successful
  weighment, by design.)
- Any failure at any step ends with the lock released and the LED clear fired.
- Unplugging any single peripheral (LED, speaker) does not stop a cycle.
- Losing ADAM stops cycles from starting. It never opens anything blind.
- No relay is left energised after a failure, a restart or a `docker stop`.
- A site engineer can read the log and reconstruct every cycle.

### Site prerequisites (checked at commissioning, not code)

1. A manual or key-switch way to open both barriers (exit fault, trapped
   truck). **Confirmed available.**
2. The barrier closes itself within about 2 s after a vehicle passes (loop or
   IR), so a second truck cannot tailgate. **Confirmed.**
3. ADAM **cannot** fall back to OFF without the PC (confirmed). The software
   guard (boot reset, OFF after every ON, OFF on shutdown, short pulse) is the
   only protection. The remaining risk is accepted: see
   [02 §3](02-hardware.md) and [07 §6](07-failure-modes.md).
4. The weighbridge has **one shared lane** per direction. Traffic on the far
   side must not be allowed to drive in while the exit barrier is open (see
   [07 §6](07-failure-modes.md) item 7). This is a site traffic rule, not code.
5. ANPR's HTTP timeout is at least 8 s and it follows the contract in
   [05 §2](05-api-contracts.md).
