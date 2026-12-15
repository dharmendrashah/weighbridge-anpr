# 12 — Learnings from the Python ANPR Project

Reference: `/Users/soni/work/linqhaul/jss/anpr`. Files read are listed at the
end. The Python project is large because it also does cameras, OCR, backend
calls, databases and dashboards. This service takes only the hardware half
and simplifies it.

## 1. Kept

| Idea                                                                                    | Reference                                               | Here                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------- |
| One shared ADAM Modbus connection, serialised, with retries and lazy connect            | `hardware/adam_client.py`                               | `infrastructure/adam/connection.ts`            |
| Relay pulse for the barrier                                                             | `hardware/boom_barrier.py`                              | `BarrierController.open(side)`                 |
| Controller never closes barriers                                                        | Python change of 2026-08-22                             | Same, and stated in [07](07-failure-modes.md)  |
| LED text over telnet, `!row1@row2` (the Huidu HTTP driver does not work on these signs) | `hardware/led_display.py` (`simple_text`)               | [02 §4](02-hardware.md)                        |
| Per-side serialised audio playback                                                      | `hardware/pa_system.py`                                 | One queue, because there is one default output |
| One vehicle in flight, gated by platform occupancy                                      | `vehicle_state.py`                                      | One lock, plus sensor check at admission       |
| Cooldown and duplicate-plate window                                                     | `hardware_flow.py`                                      | Admission checks 5 and 6                       |
| Kiosk callback `POST /vehicle-pass`, matched by echoed number                           | `app.py`, `.plan/kiosk-default-vehicle-number.md`       | [05 §3](05-api-contracts.md)                   |
| Leading-zero normalisation (`"0000"` becomes `0`)                                       | `app.py` `_compact_vehicle_number`                      | `normaliseVehicleNumber`                       |
| Hardware must never be driven by two actors at once                                     | `.plan/two-controller-shared-weighbridge-edge-cases.md` | One controller per weighbridge, one lock       |
| Idempotent hand-off from ANPR                                                           | `.plan/anpr-sensor-controller-split.md`                 | Same-number retry returns the same `cycleId`   |

## 2. Changed

| Python                                                                     | Here                                                                                       | Why                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Failed sensor read returns `false` (clear)                                 | Returns `unknown`, never treated as clear                                                  | Fails open in Python. Unsafe.                                                       |
| Five-state machine with HALTED and manual `/reset`                         | One lock, linear workflow, abort always releases                                           | KISS. Sensors are the safety net, so HALTED adds little.                            |
| Three-sensor sequence with direction swap, precursor and reversal counting | Stable-high on S2, any-high for occupancy                                                  | Direction-free and much smaller. Same idea as the reference's "sensor 2 only" mode. |
| Separate `sensor_2_only` mode                                              | `sensors.ends` list                                                                        | One mechanism for any damaged sensor.                                               |
| Persisted active cycle, restart goes to HALTED                             | In-memory only                                                                             | D4. Sensors gate the next vehicle.                                                  |
| Queue of detections inside ANPR/controller                                 | No queue. ANPR retries against `409`                                                       | D1, D2                                                                              |
| Backend trip check, default `0000` number                                  | ANPR's job                                                                                 | Out of scope                                                                        |
| Per-side direction table for sensors and barriers                          | `opposite(side)`                                                                           | One pure function                                                                   |
| pygame / GStreamer audio                                                   | `aplay` of a WAV on the default ALSA output                                                | Fewer dependencies in the image, no device names                                    |
| Raw TCP LED packet protocol                                                | Dropped                                                                                    | Never worked on these signs                                                         |
| Relay ON then OFF, OFF skipped if ON errored                               | OFF is always attempted after any ON, and both coils are forced OFF at boot (`pendingOff`) | A lost Modbus reply can hide an executed write ([03 §5](03-cycle-flow.md))          |
| Legacy `{msg: "success"}` callback body                                    | Dropped. Only the `message` shape                                                          | YAGNI. Shape confirmed at commissioning (Q5)                                        |
| Late callback after a failed weighment was a `409` and a reset             | Late pass runs an exit-only cycle when a sensor shows a truck                              | Otherwise a truck stays trapped between closed barriers ([03 §7](03-cycle-flow.md)) |
| Wall-clock timestamps for cooldowns                                        | Monotonic clock for every duration                                                         | NTP jumps must not change behaviour                                                 |

## 3. Dropped

Cameras, YOLO, OCR, backend client, SQLite, dashboards, trip not found
messages on the LED, weight display on the LED, multiple audio presets,
manual-submission and bypass endpoints, simulator.

## 4. Lessons to respect

1. **Silent wrong-vehicle risk is the real hazard**
   (`.plan/edge-cases-and-recovery.md`, Class A). A wrong number on the ticket
   is worse than a stuck gate. This is why the kiosk callback is matched by
   number and why the number is never rewritten here.
2. **Sensors lie in both directions.** Stuck-high blocks everything. Debounce
   or stable windows beat single reads.
3. **Peripherals fail often, and must not stop the line.** LED and speaker are
   best effort.
4. **The kiosk can answer faster than we expect.** Open the weighment slot
   before the first push.
5. **Two brains on one platform is the worst design.** One controller instance
   per weighbridge. Do not run two.
6. **Real field facts hide in config examples and notes**, such as the
   conflicting LED IPs. LED hosts now come from `config.json`, and are verified at the site with the bench script.

## 5. Files read

`hardware/adam_client.py`, `hardware/boom_barrier.py`, `hardware/position.py`,
`hardware/led_display.py`, `hardware/pa_system.py`,
`hardware/boom_barrier_and_position_sensors.md`, `hardware_flow.py` (header and
push helper), `app.py` (`/vehicle-pass`, manual submission),
`config-example.json`, and the `.plan/` notes on barrier and sensor
integration, the controller split, kiosk default vehicle number, position
sensor 2 only, telnet LED, shared weighbridge edge cases, and edge cases and
recovery.
