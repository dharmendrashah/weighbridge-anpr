# 05 — API Contracts

Three inbound routes, one outbound call to the kiosk. This file is the single
source of truth for payload shapes. Flow rules are in [03](03-cycle-flow.md).

Communication rule (see [01 §2](01-overview-and-scope.md)): **ANPR talks only
to the controller. The controller talks to the kiosk. The kiosk talks only to
the controller.** Nobody else calls anybody.

Diagram: draw.io page 6 (sequence).

## 1. Conventions

- JSON in, JSON out, UTF-8.
- Default `http.port` is `8000` (see [06](06-configuration.md)).
- Errors use `{ "error": "<code>" }`. The code is short and stable. No stack
  traces, no internal reasons. This holds for **every** error, including
  Fastify's own (see "Fastify rules" below).
- Every request is logged with a request id. The `authorization` header is
  redacted in the logs.

### Fastify rules (these are part of the contract)

| Rule                                                                                                                                                                                                               | Why                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| One catch-all content-type parser. The body is parsed as JSON **whatever the declared `Content-Type`** (missing, `text/plain`, `application/json; charset=...`). Empty or malformed body is `400 invalid_request`. | Fastify's default answers `415` for non-JSON types. The kiosk cannot change, so we must not depend on what it declares. |
| `bodyLimit` 16 KiB. Oversize is `400 invalid_request`.                                                                                                                                                             | Nothing legitimate is bigger.                                                                                           |
| `setErrorHandler` maps every framework error (parse, size, validation) to `{ "error": "invalid_request" }` and any other error to `500 { "error": "internal" }`.                                                   | One error shape.                                                                                                        |
| `setNotFoundHandler` returns `404 { "error": "not_found" }`.                                                                                                                                                       | Same.                                                                                                                   |
| Bearer auth for ANPR runs in an `onRequest` hook, so `401` is decided **before** the body is parsed.                                                                                                               | Matches the admission order in [03 §2](03-cycle-flow.md).                                                               |
| Fastify is given the application's pino instance (with the redaction above).                                                                                                                                       | One logger.                                                                                                             |
| While shutting down, `POST` routes answer `503 { "error": "shutting_down" }`. `GET /health` keeps answering `200`.                                                                                                 | Docker is stopping us anyway.                                                                                           |

## 2. `POST /api/v1/vehicles` — ANPR to controller

Caller: ANPR service. Auth: `Authorization: Bearer <auth.anprToken>`.

Request:

```json
{ "vehicleNumber": "MH12AB1234", "side": "LEFT" }
```

| Field                  | Rule                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `vehicleNumber`        | string, trimmed, 1–30 chars after trim. The sign shows only the first 20. Must contain at least one letter or digit. |
| `side`                 | `"LEFT"` or `"RIGHT"`. The side the vehicle arrives from.                                                            |
| `backendId`            | Optional. The backend record id ANPR matched for this plate (string or whole number, at most 100 characters).        |
| `backendVehicleNumber` | Optional. The full number on that record, for example `3422YB` when the camera read `3422` (at most 30 characters).  |

The two optional fields (0.8.0, [18](18-weighment-reconciliation.md)) are only
**recorded and checked**: the controller compares `backendId` with the one the
kiosk reports in its callback and logs the result (`scan`: `SAME`, `DIFFERENT`,
`NO_EXPECTED_ID`, `NO_SCANNED_ID`). Nothing changes for the driver, the barriers or
the answer. A missing, empty or odd value counts as absent and is **never** a `400`.
The first value for a vehicle is kept; a later different one is logged as
`anpr_record_changed`.

No other fields are read. Unknown fields are ignored, not rejected, so ANPR
can add metadata without breaking us.

Responses:

| Status | Body                             | Meaning                                                                                                                                                                         | ANPR should                                 |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `202`  | `{ "cycleId": "<uuid>" }`        | Accepted. The entry barrier is opening. Also returned for a retry of the **active** vehicle (same number, same side) once its cycle is past admission, with the same `cycleId`. | Keep the vehicle "in progress" (see below). |
| `400`  | `{ "error": "invalid_request" }` | Body failed validation.                                                                                                                                                         | Fix the bug. Do not retry unchanged.        |
| `401`  | `{ "error": "unauthorized" }`    | Missing or wrong token.                                                                                                                                                         | Fix config.                                 |
| `409`  | `{ "error": "not_available" }`   | Not now, for any reason.                                                                                                                                                        | Wait and retry later.                       |
| `500`  | `{ "error": "internal" }`        | Unexpected bug.                                                                                                                                                                 | Retry later.                                |
| `503`  | `{ "error": "shutting_down" }`   | Process is stopping.                                                                                                                                                            | Retry later.                                |

With `queue.enabled` the `409` and `503` carry a `reason` and, for a plate in the
waiting list, its `position` (1 is first in line):

```json
{ "error": "not_available", "reason": "bridge_busy", "position": 1 }
```

Reasons: `waiting_turn` (someone is ahead), `bridge_busy`, `handover` (the last truck is
still driving off), `side_change`, `middle_high`, `exit_end_high`, `held`, `relay_unsafe`,
`skipped` (an operator skipped the plate, it is refused for `queue.skipBlockS`), and
`sensors_unknown`. `queue_full` and `sensors_unreadable` come as **`503`**, never `429`.
The camera retries on both `409` and `503` every 2 s. With the flag off the body stays
`{ "error": "not_available" }`, as above.

With the flag on a repeat of a plate that already has a cycle gets the same `202` and
`cycleId`, so a lost reply is harmless.

`409` is deliberately vague (D2) when the flag is off. The real reason ([03 §1](03-cycle-flow.md)
`RejectReason`) goes to the controller log only.

### ANPR contract (what ANPR must do; not enforced here)

1. **HTTP client timeout of at least 8 s.** Admission reads the sensors for
   about 1 s and, with a slow ADAM, up to about 3 s before answering.
2. **`202` is not a promise that the vehicle will be weighed.** The cycle can
   still abort (`entry_barrier_fault`, `position_timeout`, `vehicle_left`, ...)
   and the controller never calls ANPR back. While the vehicle is still in
   view, ANPR keeps re-sending the same `{vehicleNumber, side}` every 3–5 s.
   While the cycle is active this is harmless (`202`, same `cycleId`). If the
   cycle aborted, the re-send starts a new cycle (an abort does not enter the
   recent list). After a completed cycle the recent window refuses it.
3. On `409`, retry every 1–3 s.
4. ANPR decides the number (including its "default number" for unreadable
   plates) and never sends a number it does not want printed.
5. The controller never calls ANPR and never calls the kiosk on ANPR's behalf
   in any other way.

## 2a. `POST /api/v1/unconfirmed` — ANPR to controller (0.22.0)

Caller: ANPR service. Auth: the same bearer token. For a plate the camera read and the backend did not confirm, so no vehicle is handed over. It starts nothing and changes nothing: the controller writes `anpr_unconfirmed` to the event file, so the daily report can say why a truck had no cycle ([18](18-weighment-reconciliation.md) §7.12).

```json
{ "vehicleNumber": "3422", "side": "LEFT", "result": "not_found" }
```

`result` is `not_found` (the backend knows no such vehicle) or `error` (no usable answer). Any other value, a bad `side` or an empty number is `400 { "error": "invalid_request" }`; a wrong token is `401`. Success is `202 { "status": "noted" }`. Send it once: it is not retried.

## 3. `POST /vehicle-pass` — kiosk to controller

Caller: the kiosk. Unchanged from the Python project (D5).

Auth: **none by header.** The kiosk does not send a token (confirmed by the
site), so there is no token to check. The only protection is the source-IP
allow-list: if `http.vehiclePassAllowFrom` is non-empty, any other source IP
gets `403`. The check runs before the body is read
([06](06-configuration.md)).

Request, success:

```json
{
  "message": "vehicle pass",
  "data": { "vehicleNo": "MH12AB1234", "weight": 41230, "backendId": "A-991" }
}
```

Request, failure:

```json
{ "message": "vehicle failed", "data": { "vehicleNo": "MH12AB1234" } }
```

| Field                                          | Rule                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `message`                                      | Compared case-insensitively after trim. Success: `vehicle pass`, `pass`, `success`. Failure: `vehicle failed`, `vehicle fail`, `failed`, `fail`. Anything else (or missing) is `400`.                                                                                                                                                                                                      |
| `data.vehicleNo`                               | A string, **or** a finite integer within the JS safe-integer range. Normalised before matching. **Required for a success outcome** (missing, `null`, boolean, object, array or an out-of-range number is `400`). Optional for a failure outcome.                                                                                                                                           |
| `data.weight`, `data.backendId`, `data.reason` | Optional, any scalar. Logged only. `reason` (0.5.0) explains a `vehicle failed`; the kiosk may send it later.                                                                                                                                                                                                                                                                              |
| `data.cycleId`                                 | Optional string, 1–100 chars. The id the controller sent in its push to the kiosk. If present it **outranks the number**: the callback matches only the active cycle (or the late-pass memory) with that exact id, so a callback from an earlier visit of the same plate is refused. If absent, matching falls back to the number, as before. `vehicleNo` is still required for a success. |

**Cycle id.** The controller creates it, one per visit (ANPR stays dumb and sends
only the plate and side). It is returned in the `202`, pushed to the kiosk as
`{"vehicleNo", "cycleId"}`, and is on every log line of the cycle. A kiosk that
ignores the extra field changes nothing. A kiosk that echoes it back in
`data.cycleId` gets exact matching.

The legacy `{"msg": "success"}` body from the reference is **not** accepted
(YAGNI). The `message` shape comes from the reference and is still confirmed at
commissioning with a real callback ([11](11-open-questions.md) Q5).

**Normalisation** (one function, `normaliseVehicleNumber`, used for admission,
duplicate detection and this match):

1. `String(value)`, uppercase.
2. Remove every character that is not `A–Z` or `0–9`.
3. If the result is all digits, strip leading zeros. (A JSON-numeric `"0000"`
   arrives as `0`. `"007"` arrives as `7`.) An all-zero value becomes `"0"`.
4. If the result is empty, the number is invalid (`400` for ANPR, `400` for
   the kiosk).

Responses:

| Status | Body                               | Meaning                                                                                                                    |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `200`  | `{ "status": "ok" }`               | Matched the active cycle (or accepted as a late pass, [03 §7](03-cycle-flow.md)). Outcome recorded.                        |
| `400`  | `{ "error": "invalid_request" }`   | Not JSON, bad shape, unknown `message`, or a success without a usable `vehicleNo`.                                         |
| `403`  | `{ "error": "forbidden" }`         | Source IP not in `http.vehiclePassAllowFrom`.                                                                              |
| `409`  | `{ "error": "no_matching_cycle" }` | No active cycle, number mismatch, push not started, duplicate, or a late pass the sensors do not support. Nothing changed. |
| `503`  | `{ "error": "shutting_down" }`     | Process is stopping.                                                                                                       |

The handler only resolves the cycle's weighment promise (or starts the
exit-only cycle) and returns. It never waits for a barrier.

A second callback for the same cycle returns `409`. The first one wins.

Every callback is logged as `vehicle_pass_received` with its raw body (a `403` is
refused before the body is read, so it logs only the source IP). A `409` also logs
`weighment_refused` with a `why`: `no_active_cycle`, `plate_differs`,
`cycle_id_differs`, `push_not_started`, `already_resolved`, `exit_only_cycle`,
`late_window_expired` or `late_sensors_refused`. The kiosk does not retry, so these
are the only trace. `/admin/status` (the TUI and `wb-controller status`) shows `checks` counters
(`callback.*`, `scan.*`, `plate.*`) since the last start, and `ledger` (`{ok, queued, dropped,
lastErrorAt}`, or `null` when the event file is off, [18 §7.6](18-weighment-reconciliation.md)).

**What the kiosk does after a non-`200` (confirmed by the site):** nothing. It
does not retry. It goes back to waiting for the next vehicle scan. So a
callback we answer with `409` is lost for good. That is why the late-pass window
([03 §7](03-cycle-flow.md)) is generous, and why a `409` on a late pass leaves
the truck to the manual barrier release.

## 4. `GET /health` — liveness

Returns `200 { "status": "ok" }` whenever the process is serving HTTP, also
during shutdown. It does **not** report hardware state, busy state or
readiness. Docker uses it for the container health check. Exposing readiness
here would break D2.

## 5. Outbound: controller to kiosk

`POST <kiosk.url>` with `Content-Type: application/json`:

```json
{ "vehicleNo": "MH12AB1234" }
```

- The number is the display value ANPR sent, not the normalised one.
- Success = HTTP `200`. Anything else, or a timeout after `kiosk.timeoutMs`,
  is a failed attempt.
- The workflow tries up to `kiosk.retryAttempts` **total attempts**, with
  linear backoff (`attempt × kiosk.retryBackoffMs`). It stops as soon as a
  callback resolves the weighment slot.
- A timed-out attempt may have been received. The kiosk handles a repeated
  push: it carries on with the last number it was given (confirmed by the
  site, [11](11-open-questions.md) Q15). The kiosk is also told this is the
  vehicle we expect and always accepts the number we push, so ANPR's number is
  the one printed (Q2).
- The response body is ignored. The weighment outcome only comes from
  `/vehicle-pass`.
- The kiosk is never called for anything else.

## 6. Outbound: controller to LED (telnet)

Not a public contract. Exact requests are in [02 §4](02-hardware.md).

## 7. The admin socket is not part of these contracts

The TUI talks to a second server on a Unix socket inside the container. ANPR
and the kiosk cannot reach it. Its API is internal and versioned by
`apiVersion`: see [13 §4](13-operator-tui.md).

## 8. Schemas live in code once

Zod schemas in `src/infrastructure/http/schemas.ts` are the only definition
the server uses. If this file and the schema disagree, the schema is a bug
unless a doc change was agreed. Contract tests post the examples above
verbatim (see [09](09-testing-strategy.md)).
