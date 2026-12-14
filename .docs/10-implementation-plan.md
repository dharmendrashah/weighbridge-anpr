# 10 — Implementation Plan

Phases are ordered so that each ends with something runnable and testable.
No phase starts until the previous exit criteria hold. The workflow is built
and proven against fakes **before** any real adapter exists.

Status: phases 0–4a are built and tested. Phase 5 (site commissioning) is next.

## Phase 0 — Skeleton

- `package.json`, `tsconfig.json` (strict flags from [04 §7](04-architecture.md)),
  ESLint with the import rules, Prettier, Vitest, `config.example.json`.
- Folder layout from [04 §2](04-architecture.md), empty modules.
- CI runs lint, typecheck, test.
- Pin Node LTS and dependency versions in the lockfile.

Exit: `npm run lint && npm run typecheck && npm test` pass on an empty project.
A deliberate bad import (domain importing infrastructure) fails lint.

## Phase 1 — Domain and application core (no I/O)

- `Side`, `opposite`, `normaliseVehicleNumber`, `StableCondition` (with the
  reset-on-`unknown` and gap rules), `Cycle`, `CycleState`, `AbortReason`,
  `RejectReason`.
- The seven ports (including `Logger`), `CycleConfig`.
- `AdmissionPolicy`.
- All fakes, including `FakeClock`.
- `CycleCoordinator` (admission with `ADMITTING`, recent list, `lastAbort`,
  late pass, shutdown) and `CycleWorkflow`.

Exit: scenarios 1–45 in [09 §3](09-testing-strategy.md) pass against fakes.

## Phase 2 — HTTP surface

- Fastify server, zod schemas, the three routes, the Fastify rules in
  [05 §1](05-api-contracts.md) (content-type parser, error and not-found
  handlers, body limit, `onRequest` auth), the `/vehicle-pass` token and
  source-IP checks, graceful `503` while shutting down.
- Config loader with the validation rules in [06 §3](06-configuration.md).
- Pino logger with redaction, `weighbridgeId` and `cycleId` child loggers.
- `src/healthcheck.ts`.
- Development without hardware uses the test fakes in a separate dev entry
  point (`src/dev.ts`, not shipped in the image). There is **no** CLI flag in
  the service, because everything comes from `config.json`.

Exit: the HTTP tests in [09 §5](09-testing-strategy.md) pass. The process boots,
serves `/health`, and handles SIGTERM.

## Phase 3 — Adapters

Build and contract-test one at a time, riskiest first.

1. ADAM: connection (per-request mutex, socket destroy on error, keepalive), `BarrierController` with `pendingOff` / relay guard / `shutdown`, `PlatformSensors` (single FC02 request), idle monitor.
2. Kiosk client.
3. Telnet LED adapter (`node:net`, negotiation refused, `!row1@row2`, [02 §4](02-hardware.md)).
4. ALSA audio player.

Exit: contract tests in [09 §4](09-testing-strategy.md) pass for all four. Real
adapters replace fakes in `main.ts`.

## Phase 4a — Operator TUI

Depends on Phase 1 (the core hooks) and Phase 2 (the app factory).

- Core hooks in Phase 1 already: `operatorRequest` checks in the wait loops,
  `operator_reset`, `held`, `forceOff()`, per-coil serialisation in `open()`.
- `Metrics`, the metered decorators, the event ring, `OperatorService`.
- `src/admin-contract/` and the admin Fastify server on the Unix socket.
- `src/tui/` with Ink, built to `dist/tui.js`. `wb-tui` helper script.
- Tests: scenarios 46–65 ([09 §3](09-testing-strategy.md)), admin and TUI
  tests ([09 §5](09-testing-strategy.md)).

Exit: every action in [13 §3](13-operator-tui.md) works against the fakes, and
the TUI renders every snapshot in the test set. With the TUI never opened,
scenarios 1–45 pass unchanged.

## Phase 4 — Container

- Dockerfile and compose from [08](08-docker-deployment.md).
- `src/bench.ts` compiled to `dist/bench.js`, shipped in the image.
- `dist/tui.js` and `/run/wb` in the image ([08](08-docker-deployment.md)).
- Smoke test in CI: image builds, container starts, `/health` is `200`.
- Release flow and one-command installer ([08 §6.1, §7, §8](08-docker-deployment.md)):
  `deploy/` (installer, `wb-controller` CLI, production compose, systemd unit),
  `scripts/release.sh`, `scripts/package-release.sh`, `release.yml`, installer test in CI.

Exit: the image runs on a Linux host, `bench audio` plays through a USB card
from inside the container, and the container starts with the sound cards
unplugged.

## Phase 5 — Site commissioning

- Walk the checklist in [09 §7](09-testing-strategy.md). Resolve every
  **ASSUMED** item in [11](11-open-questions.md). Update docs and
  `config.example.json` with the confirmed values.
- Parallel run: ANPR sends to the controller while an operator watches.
  The Python system stays the fallback until sign-off.

Exit: one truck from each side completes a full cycle, three times each.

## Phase 6 — Go-live and review

- Cut over. Watch logs for a week.
- Review the "not built" list in [04 §8](04-architecture.md). Add something
  only if the log shows it was actually needed.

## Definition of done (every phase)

- Lint, typecheck, tests green in CI.
- No `any`, no non-null assertion `!` and no `@ts-ignore` without a comment
  and a link to a reason.
- New behaviour has a scenario in [09](09-testing-strategy.md).
- Every new config value is in [06](06-configuration.md) and `config.example.json`.
- No feature outside [01 §3](01-overview-and-scope.md).

## Pull-request review checklist

- Does it add anything on the YAGNI list? Why now?
- Does an application class import infrastructure? (Lint should stop it.)
- Does a port method throw? (Should return a result.)
- Does a new wait use a monotonic deadline and handle `unknown`? Does a new
  detached task have its own timeout?
- Does a new adapter call blow up when the device is offline at boot?
- Does the change keep "`unknown` is never `clear`" and "OFF is always sent after ON"?
- Does it read an environment variable or add a CLI flag? (It must not. Only `tui` and `bench` may have flags.)
- Does a new operator action go through the same barrier controller, relay guard and `cycleId` check as a cycle?

## Rough effort

Phases 0–2: about a week. Phase 3: about a week. Phase 4a (TUI): about a week. Phase 4: two to three days.
Phase 5 depends on site access. Estimates only, to be revised after Phase 1.
