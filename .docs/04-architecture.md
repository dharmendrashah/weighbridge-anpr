# 04 — Architecture

Diagram: draw.io page 7.

## 1. Style

Ports and adapters, kept small. Three layers, dependencies point inward:

```
infrastructure  ──►  application  ──►  domain
 (adapters, HTTP,     (use cases,        (pure rules,
  config, logging)     ports)             no I/O)
```

`main.ts` is the composition root. It builds the adapters, passes them into
the application classes by constructor, and starts the HTTP server. There is
no DI container.

## 2. Folder layout

```
wb-hardware-controller/
├─ .docs/
├─ assets/audio/                move-forward.wav
├─ src/
│  ├─ domain/
│  │  ├─ side.ts                Side = 'LEFT' | 'RIGHT', opposite()
│  │  ├─ vehicle-number.ts      display value + normalised match key
│  │  ├─ stable-condition.ts    "true for N ms" timer, fed by samples
│  │  └─ cycle.ts               Cycle data, CycleState, AbortReason, RejectReason
│  ├─ application/
│  │  ├─ ports/                 barrier-controller, platform-sensors,
│  │  │                         led-display, audio-player, kiosk-client,
│  │  │                         clock, logger
│  │  ├─ operator-service.ts    manual actions (13)
│  │  ├─ metrics.ts             last 200 cycles, counters (13)
│  │  ├─ metered/               decorators around ports, feed Metrics (13)
│  │  ├─ cycle-config.ts        CycleConfig, the timings the application needs
│  │  ├─ admission-policy.ts    pure: snapshot in, accept/reject out
│  │  ├─ cycle-coordinator.ts   owns the lock, the recent list, callbacks
│  │  └─ cycle-workflow.ts      the linear steps from 03-cycle-flow
│  ├─ admin-contract/           zod schemas shared by the admin server and the TUI
│  ├─ tui/                      Ink app, built to dist/tui.js (13)
│  ├─ infrastructure/
│  │  ├─ adam/                  connection (mutex, retry), barrier, sensors
│  │  ├─ led/                    led-display adapter (telnet)
│  │  ├─ audio/                 aplay adapter
│  │  ├─ kiosk/                 http kiosk client
│  │  ├─ http/                  fastify server, routes, zod schemas, error handlers
│  │  ├─ admin/                 second Fastify on a Unix socket, operator routes (13)
│  │  ├─ logging/               pino instance, redaction, Logger adapter, event ring
│  │  ├─ config/                config.json loading (zod)
│  │  └─ system-clock.ts
│  ├─ healthcheck.ts            Docker health probe, reads http.port from config
│  └─ main.ts                   composition root
├─ src/dev.ts                   dev-only entry with fakes, not shipped
├─ src/bench.ts                 commissioning tool, real adapters, compiled to dist/bench.js, not the service
├─ test/                        mirrors src/, plus test/fakes/
├─ Dockerfile  docker-compose.yml  config.example.json
└─ package.json  tsconfig.json  eslint.config.js  vitest.config.ts
```

Import rules, enforced by ESLint `no-restricted-imports` per folder:

| Folder           | May import                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `domain`         | nothing outside `domain`                                                                     |
| `application`    | `domain`, `application` (no pino, no config module)                                          |
| `infrastructure` | `domain`, `application` (ports and `CycleConfig`), third-party libs                          |
| `tui`            | `admin-contract`, Ink, React. Never `domain`, `application` or `infrastructure`              |
| `admin-contract` | nothing                                                                                      |
| `main.ts`        | everything. It maps the validated zod config onto `CycleConfig` and the adapter option types |

## 3. Ports (the seven interfaces the application depends on)

| Port                | Methods                                                                               | Failure contract                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BarrierController` | `open(side, signal)`, `isSafe()`, `shutdown(budgetMs)`                                | `open` resolves `ok` or `fault`, never throws. An aborted pulse writes OFF at once and resolves `fault`. `isSafe()` is false while any coil may be energised (always at boot). `shutdown` forces every coil OFF within the budget.              |
| `PlatformSensors`   | `read()` → snapshot `{ middle, ends }` where each value is `high`, `low` or `unknown` | Never throws. One attempt, no retry. Unreadable = `unknown`. All sensors come from one request.                                                                                                                                                 |
| `LedDisplay`        | `show(side, text)`, `clear(side)`                                                     | Best effort. Never throws. Returns `ok` or `failed`.                                                                                                                                                                                            |
| `AudioPlayer`       | `play(side, clip)`                                                                    | Best effort. Never throws.                                                                                                                                                                                                                      |
| `KioskClient`       | `sendVehicleNumber(number)`                                                           | Resolves `acked` or `failed`. Retries live **inside the workflow**, not the adapter.                                                                                                                                                            |
| `Clock`             | `monotonicMs()`, `wallIso()`, `sleep(ms, signal)`                                     | `sleep` **resolves** `'elapsed'` or `'aborted'`, never rejects. `monotonicMs()` drives every duration, window and cooldown. `wallIso()` is for log timestamps only. Lets tests run a 5-minute cycle in milliseconds and test a wall-clock jump. |
| `Logger`            | `debug/info/warn/error(event, fields)`, `child(fields)`                               | Never throws. Implemented by a thin pino adapter. The application never imports pino.                                                                                                                                                           |

Each port is small and serves one caller. The workflow never sees Modbus,
HTTP forms or ALSA. Domain-level helper types (`AdmissionSnapshot`,
`WeighmentOutcome`, `SensorSnapshot`) live next to the class that owns them:
`application/admission-policy.ts`, `application/cycle-coordinator.ts`,
`application/ports/platform-sensors.ts`.

## 4. Application classes

| Class              | Responsibility                                                                                                                                                                                                                                               | Depends on                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `AdmissionPolicy`  | Decide accept / reject from a plain snapshot (active cycle, now, last release, recent list, relay safe flag, sensor result). Pure function.                                                                                                                  | domain only                                                                                              |
| `CycleCoordinator` | Owns `activeCycle`, the recent-vehicles list, `lastReleaseAt`, `lastAbort` and the shutting-down flag. Exposes `submitVehicle()`, `reportWeighment()` (including the late-pass rule) and `shutdown()`. Runs the admission sensor check. Starts the workflow. | `AdmissionPolicy`, `PlatformSensors`, `BarrierController` (`isSafe`), `CycleWorkflow`, `Clock`, `Logger` |
| `CycleWorkflow`    | Run steps 1–7 of [03 §4](03-cycle-flow.md) (or 5–7 for an exit-only cycle). Always ends with the release `finally`.                                                                                                                                          | all seven ports                                                                                          |

| `OperatorService` | Validates and runs manual actions (open, reset, force finish, hold, emergency, guards, LED, audio). No I/O of its own. See [13](13-operator-tui.md). | `CycleCoordinator`, `BarrierController`, `LedDisplay`, `AudioPlayer`, `Metrics` |
| `Metrics` | Last 200 cycle records, admission and device counters. In memory only. | `Clock` |

`CycleCoordinator` is the only thing the **public** HTTP routes talk to. The admin routes talk to `OperatorService` and `Metrics`. Routes carry no
business logic.

## 5. Concurrency model

- **One lock, one thread.** Reserve the lock with a synchronous check-and-set
  before any `await`.
- **One workflow at a time**, one `AbortController` per cycle. The signal
  carries **shutdown only**. Timeouts are not signals. Each wait step in the
  workflow races named outcomes and maps the winner to an `AbortReason`:

  ```
  wait for: stable condition | slot resolved | deadline (clock.monotonicMs) | signal
  ```

  Every wait is a loop of `sleep(pollIntervalMs, signal)` that resolves
  `'aborted'` (never throws) and checks the deadline each iteration. This keeps
  "timeout" and "shutdown" distinguishable.

- **Hardware access is serialised per request, per device.** The ADAM
  connection has a mutex held for one request only, never across a pulse sleep.
  Each LED sign has a mutex. Each speaker has a one-deep queue.
- **The kiosk callback is a promise.** The coordinator holds a deferred
  `weighment` object, created before the first push. The route resolves it. The
  push loop and the workflow both watch it.
- **Detached work** (LED show/clear, audio, the relay guard) is started with
  its own timeout, never awaited by the workflow, and can never throw into it.

## 6. Error handling

- Critical ports return a result value. The workflow turns a failure into an
  `AbortReason`. No exception crosses a port boundary.
- Unexpected exceptions inside the workflow are caught by the outer `finally`,
  logged as `internal_error`, and end in a normal abort and release.
- A global `unhandledRejection` handler logs the error at `fatal`. If a cycle
  is active it aborts that cycle with `internal_error`, so the lock cannot be
  held by an orphaned task. The process continues. `uncaughtException` runs the
  relay OFF step and exits ([07 §4](07-failure-modes.md)).
- Validation errors from HTTP input are `400`. Everything else is a typed
  result, never a thrown string. Fastify's own errors are mapped to the
  contract shape ([05 §1](05-api-contracts.md)).

## 7. Technology choices

| Concern         | Choice                                                                                                    | Why                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Runtime         | Node.js current LTS (24 at time of writing, verify at kickoff)                                            | Native `fetch`, `AbortSignal.timeout`, long support window             |
| Language        | TypeScript, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, ESM | "Strict" as requested                                                  |
| HTTP server     | Fastify                                                                                                   | Typed, tiny, fast `inject()` for tests                                 |
| Validation      | zod, for both HTTP bodies and `config.json`                                                               | One schema library. Config fails fast at boot                          |
| Modbus          | `modbus-serial`                                                                                           | Maintained, TypeScript types, has a TCP server for test fakes          |
| Outbound        | Built-in `fetch` for the kiosk. `node:net` for the telnet LED signs                                       | No extra dependency ([02 §4](02-hardware.md))                          |
| Logging         | pino, JSON to stdout, redacting `authorization`. One instance, also handed to Fastify                     | Docker collects it. Child logger carries `weighbridgeId` and `cycleId` |
| Tests           | Vitest                                                                                                    | Fast, TypeScript native, fake timers                                   |
| Lint / format   | ESLint (typescript-eslint strict) and Prettier                                                            | Includes the import rules above                                        |
| Package manager | npm with a committed lockfile                                                                             | Fewest moving parts                                                    |

Exact versions are pinned in `package-lock.json` at Phase 0. We do not
hard-code version numbers in these docs.

## 8. How the principles apply

### SOLID

| Principle                 | Where it shows up                                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S**ingle responsibility | `AdmissionPolicy` only decides. `CycleCoordinator` only owns the lock. `CycleWorkflow` only sequences. Each adapter talks to one device. `StableCondition` only measures "true for N ms".                    |
| **O**pen / closed         | A network speaker is a new `AudioPlayer` adapter. A different position rule is a new use of `StableCondition`. Neither edits the workflow.                                                                   |
| **L**iskov substitution   | Every adapter and every fake honours the port contract in §3: never throw, `unknown` is not `low`. Contract tests run the same suite against the real adapter (with a protocol fake) and the in-memory fake. |
| **I**nterface segregation | Seven tiny ports instead of one `Hardware` interface. The workflow cannot call what it does not need.                                                                                                        |
| **D**ependency inversion  | Application imports interfaces it owns. Adapters implement them. `main.ts` is the only place that knows both.                                                                                                |

### KISS

- No queue, no database, no event bus, no state-machine library, no DI
  container, no plugin system.
- One `async` function per cycle. Linear code beats a transition table here.
- Config is one JSON file (`config.json`), parsed and validated once at boot, and no environment variables.
- Three HTTP routes. No hidden extras.

### YAGNI: explicitly not built in v1

| Not built                                                              | Why not now                                                                         |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Queue or ready endpoint                                                | D1, D2                                                                              |
| Persistence or restart recovery                                        | D4                                                                                  |
| Persisted history, metrics endpoint, web dashboard                     | In-memory stats in the TUI, logs for history ([13](13-operator-tui.md))             |
| Network-reachable operator API, config editing, runtime sensor masking | Safety and attack surface. The TUI is host-local only (D8)                          |
| Closing barriers                                                       | Site hardware does it                                                               |
| "Correct your position", "move back" and other prompts                 | Not requested. Port supports more clips later                                       |
| Three-sensor precursor / reversal logic                                | Stable-high on S2 is simpler and was proven in the reference's "sensor 2 only" mode |
| Direction-aware sensor swapping                                        | Not needed, see [02 §2](02-hardware.md)                                             |
| Network speakers, other LED protocols                                  | One adapter each. Add when a site needs it                                          |
| Multi-weighbridge, multi-tenant                                        | One controller per weighbridge                                                      |
| Simulator mode with scripted sensors                                   | Test fakes cover it. Revisit if site demos need it                                  |
| Mandatory authentication on `/vehicle-pass`                            | Kiosk cannot change and sends no token. The source-IP allow-list is enough          |
| `GET` cycle status or ready endpoint for ANPR                          | D1, D2. ANPR re-sends instead                                                       |
| Repeating the "aage badho" prompt                                      | Not requested. Revisit after commissioning (Q11)                                    |
| Sensor-watch warnings during weighing beyond "vehicle left"            | The kiosk weighs; we only watch for an empty platform                               |

## 9. Observability

- Every state change and device call logs one JSON line with `cycleId`,
  `vehicleNumber`, `side`, `state`, `durationMs`.
- Levels: `info` normal steps, `warn` best-effort failures and unmatched
  callbacks, `error` aborts and hardware faults.
- Admission rejections log with the **internal reason** (`RejectReason`,
  [03 §1](03-cycle-flow.md)) and the per-sensor state. ANPR never sees the
  reason. The first rejection per `(number, reason)` in 60 s is `info`, repeats
  are `debug`. The coordinator keeps one small map for that.
- Every manual action logs `operator_action {action, operator, args, result, cycleId}`.
- `GET /health` is liveness only (see [05](05-api-contracts.md)).
