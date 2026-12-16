# WB Hardware Controller — Planning Docs

Status: **implemented (phases 0–4a). Phase 5, site commissioning, is next.**
Date: 2026-12-14

A small Node.js / TypeScript service, shipped as a Docker container, that
drives the physical weighbridge hardware: two boom barriers, two LED
signs, two speakers and the platform position sensors. It does nothing else.

It is a rewrite of the hardware half of the Python ANPR project
(`/Users/soni/work/linqhaul/jss/anpr`). Cameras, OCR, backend trip checks,
databases and dashboards stay out of this service.

## The idea in one paragraph

The weighbridge is bidirectional and holds one vehicle at a time. ANPR
detects a vehicle, checks it against the backend, and POSTs
`{vehicleNumber, side}` to the controller. If the controller is free it
answers `202` and runs one cycle. If not, it answers `409` and ANPR tries
again later. The controller keeps no queue and exposes no ready state. The
cycle opens the barrier on the side the vehicle came from, shows the number
on that side's LED, says "aage badho", waits until the position sensors
confirm the vehicle is parked, and sends the number to the kiosk. When the
kiosk calls back to say the weighment is done, the controller opens the
barrier on the other side, waits for the platform to clear, and releases the
lock.

## Reading order

| #   | File                                                             | What it answers                                                         |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 01  | [01-overview-and-scope.md](01-overview-and-scope.md)             | What we build, what we do not, decisions already made                   |
| 02  | [02-hardware.md](02-hardware.md)                                 | Devices, wiring assumptions, directions, protocols                      |
| 03  | [03-cycle-flow.md](03-cycle-flow.md)                             | Admission rules, every step of a cycle, timeouts, aborts                |
| 04  | [04-architecture.md](04-architecture.md)                         | Layers, ports and adapters, folder layout, SOLID / KISS / YAGNI mapping |
| 05  | [05-api-contracts.md](05-api-contracts.md)                       | The HTTP contracts with ANPR and the kiosk                              |
| 06  | [06-configuration.md](06-configuration.md)                       | Every `config.json` key, with defaults                                  |
| 07  | [07-failure-modes.md](07-failure-modes.md)                       | What breaks, what the controller does, what the operator sees           |
| 08  | [08-docker-deployment.md](08-docker-deployment.md)               | Image, compose file, audio devices, logs, shutdown                      |
| 09  | [09-testing-strategy.md](09-testing-strategy.md)                 | Test layers, fakes, the scenario matrix, site commissioning             |
| 10  | [10-implementation-plan.md](10-implementation-plan.md)           | Phases, exit criteria, definition of done                               |
| 11  | [11-open-questions.md](11-open-questions.md)                     | Assumptions to confirm with the site, ranked                            |
| 12  | [12-reference-learnings.md](12-reference-learnings.md)           | What we carry over from the Python project, change, or drop             |
| 13  | [13-operator-tui.md](13-operator-tui.md)                         | The operator terminal UI, its actions, the admin socket API             |
| 14  | [14-real-world-scenarios.md](14-real-world-scenarios.md)         | What happens at the gate, handover and side changes in practice         |
| 15  | [15-execution-plan.md](15-execution-plan.md)                     | Release order R0 to R3, edge cases, rollback                            |
| 16  | [16-watchman.md](16-watchman.md)                                 | Plain-language problem messages, TUI, command, WhatsApp push            |
| 18  | [18-weighment-reconciliation.md](18-weighment-reconciliation.md) | DRAFT: check the scanned plate against the camera plate, owner view     |
| —   | [wb-draw.drawio](wb-draw.drawio)                                 | All diagrams, one per page (see below)                                  |

## Diagrams (`wb-draw.drawio`)

Open with diagrams.net / the draw.io desktop app. Each tab is one diagram.

| Page | Diagram                                                            |
| ---- | ------------------------------------------------------------------ |
| 1    | Platform layout and direction mapping                              |
| 2    | System context                                                     |
| 3    | Admission (`POST /api/v1/vehicles`)                                |
| 4    | Cycle flow (happy path and aborts)                                 |
| 5    | Cycle state machine                                                |
| 6    | Sequence: ANPR, controller, hardware, kiosk                        |
| 7    | Architecture: layers, ports, adapters (incl. admin server and TUI) |
| 8    | Operator TUI: screen layout                                        |
| 9    | Operator TUI: action flow and safety rules                         |

## Rules every file follows

- One source of truth per fact. Config key names live in 06, endpoint shapes
  in 05, timeouts and states in 03. Other files link instead of repeating.
- Anything not confirmed with the site is marked **ASSUMED** and listed in
  [11-open-questions.md](11-open-questions.md).
