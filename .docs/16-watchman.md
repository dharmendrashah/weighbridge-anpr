# 16. Watchman: tell the operator, in plain words, when hardware is failing

**Status: DRAFT for owner approval (2026-12-16). Not built.** Release **W**
(0.4.8) in [15](15-execution-plan.md). It is built after R0 (0.4.7) and does not
depend on the queue work.

## 1. The goal

The controller already notices most hardware trouble, but it only writes a log
line or colours a small box in the TUI. Nobody reads a log at 03:00. The watchman
turns a failing device into **one short message, in simple words, that says what is
wrong, what it means for trucks, and what to do.** A child should be able to read
it. It names the weighbridge and the side.

It **only watches and tells.** It never opens a boom, never changes a sensor, never
blocks or admits a truck. A watchman that can break the weighbridge is worse than no
watchman.

## 2. What it watches (one list per weighbridge, per side)

| Kind           | Where     | Sign of trouble                                                                       | Level |
| -------------- | --------- | ------------------------------------------------------------------------------------- | ----- |
| `led`          | each side | LED sign does not answer for `deviceDownAfterS`                                       | CHECK |
| `speaker`      | each side | Audio check or play fails for `deviceDownAfterS`                                      | CHECK |
| `kiosk`        | the gate  | Kiosk probe or push fails for `deviceDownAfterS`                                      | STOP  |
| `adam`         | the gate  | The ADAM box does not answer (reads and writes both fail)                             | STOP  |
| `boom`         | each side | The ADAM answers reads but the boom command fails                                     | STOP  |
| `end_stuck`    | each end  | An end sensor reads high for `sensorStuckS` with no cycle running                     | CHECK |
| `middle_stuck` | the gate  | The middle sensor reads high for `sensorStuckS` with no cycle running                 | STOP  |
| `middle_dead`  | the gate  | Three trucks in a row ended in `position_timeout`, with no success between            | CHECK |
| `turned_away`  | the gate  | Trucks are refused as `pad_occupied` for `refusedAfterS` and nothing is on the bridge | CHECK |
| `no_vehicle`   | the gate  | No ANPR post and no sensor high for `noVehicleAfterS` (3 hours)                       | CHECK |

`STOP` means trucks cannot be served. `CHECK` means the site still works but a
person should look. Not watched, on purpose: the controller program itself being
down (see §6), a sign that is on but shows nothing, a camera that is blurry.

## 3. Rules

| Rule               | Behaviour                                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Raise              | A problem is raised when its sign of trouble has lasted the time in §2. One short failure is never a message.                                                                                                                                                |
| Clear              | A problem clears after the device has been fine for `clearAfterS` (30). This stops flapping.                                                                                                                                                                 |
| Once               | One log line `watchman_raised`, one `watchman_cleared`. While a problem stays, the TUI shows it all the time and the log repeats it every `reminderEveryS` (1800), never every tick.                                                                         |
| Root cause first   | If the ADAM is down, the sensor, boom, `turned_away` and `no_vehicle` messages are **not** shown. Only the ADAM message is. When the ADAM returns, those timers start again from zero (a 4-hour outage must not end with a "no trucks for 3 hours" message). |
| Cause over symptom | `turned_away` is not shown while `end_stuck` or `middle_stuck` is.                                                                                                                                                                                           |
| Cycle running      | Sensor checks look only at reads taken while no cycle is running (the same rule as 15 R0). A truck on the bridge never raises a sensor message.                                                                                                              |
| Masked sensor      | If R0 quarantine has masked the end, the message says so and says the booms must stay down.                                                                                                                                                                  |
| Quiet hours        | Optional `watchman.quietHours` stops only `no_vehicle`, between two times of day in a named time zone. The 3 hours start again when the quiet hours end.                                                                                                     |
| Start-up           | All timers start at boot. `no_vehicle` therefore means "since the controller started" for the first 3 hours, and the message says so.                                                                                                                        |
| Own failure        | Any error inside the watchman is caught and logged as `watchman_error`. The next tick runs. Cycles are never affected.                                                                                                                                       |
| Time               | Monotonic clock for every duration. Wall clock only for quiet hours.                                                                                                                                                                                         |

## 4. How the operator is told

| Channel       | What                                                                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TUI           | A **Watchman** panel at the top of the first screen, red for `STOP`, yellow for `CHECK`, one block of three short sentences per problem. A cleared problem shows `fixed at 14:02` for 10 minutes. |
| Command       | `wb-controller watchman` prints the open problems in the same words and exits `0` (none), `1` (some), `2` (the controller does not answer). It also works over SSH.                               |
| Status API    | `status.watchman`: `problems: [{id, kind, side, level, sinceMs, message, details}]`, `.default([])`, **no `API_VERSION` bump**.                                                                   |
| Log           | `watchman_raised`, `watchman_cleared`, with the technical `details`.                                                                                                                              |
| Phone or chat | **Not built.** It needs a decision from the owner (§8). The status field and the exit code are the hook for it.                                                                                   |

## 5. The message book

Every message follows one order: **where → what → why → how**.

```
STOP: WB02 · BOTH · KIOSK | WHAT: … | WHY: … | HOW: 1) … 2) … 3) …
```

- **Where** is `<weighbridge> · <side> · <part>`. The part is one of `LED SIGN`,
  `SPEAKER`, `KIOSK`, `ADAM GATE BOX`, `BOOM`, `POSITION SENSOR S1/S2/S3`,
  `POSITION SENSORS` or `ANPR CAMERA`. A problem that is not on one side says `BOTH`.
  `STOP` or `CHECK` opens the line.
- **What** names the exact thing: the address of the sign, the kiosk or the gate box,
  or the sensor and its gate-box input (`S1 (ADAM input 2)`). The addresses come from
  `config.json`.
- **Why** says who was hurt. If a truck came while the part was failing, it names it:
  `Truck 4132 (RIGHT) came 3 min ago, but we could not show it on the left sign.` A truck
  that came before the failure started is never named.
- **How** is numbered steps and, where one exists, the command to test it
  (`wb-controller bench led left TEST`, `wb-controller bench audio left kiosk`).

A reminder starts `STILL OPEN 30 min.`, a recovery is `FIXED: WB02 · LEFT · LED SIGN | …`.
What and why are at most three sentences. Plain words, no `HTTP`, `TCP`, `relay`,
`telnet`, `timeout` or error codes (the part names, addresses and commands above are
the only technical words). A test enforces this on every message. "Eye" means a
position sensor. The technical `details` line stays in the log and the TUI for the engineer.

The table gives the base words. `{truck}` is added to _Why_ when a truck was hurt.

| ID  | Kind                | Where                   | What is wrong                                                        | Why                                                       | How                                                                                  |
| --- | ------------------- | ----------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| M1  | `led`               | `LED SIGN`              | The {side} sign ({address}) is not answering.                        | {truck} we could not show it. / Drivers cannot read it.   | Check power, check the network cable, test with `bench led`.                         |
| M2  | `speaker`           | `SPEAKER`               | The {side} speaker did not play.                                     | {truck} we could not say it. / Drivers cannot hear it.    | Check it is on and the USB cable is in, turn the volume up, test with `bench audio`. |
| M3  | `kiosk`             | `KIOSK`                 | The kiosk computer ({address}) is not answering.                     | Nobody can be weighed.                                    | Check it is on, check its program is open, else call the engineer.                   |
| M4  | `adam`              | `ADAM GATE BOX`         | The gate box ({address}) is not answering.                           | We cannot read the sensors. No truck can come in.         | Check power, check the network cable, else call the engineer.                        |
| M5  | `boom`              | `BOOM`                  | The {side} boom did not move when we asked.                          | A truck may be stuck behind the bar.                      | Go to the {side} boom and lift it by hand. Call the engineer.                        |
| M6  | `end_stuck`         | `POSITION SENSOR S1/S3` | S1 (ADAM input 2) has said "truck here" for 15 minutes.              | Nobody may be there. Trucks on that side must wait.       | Look at the end, clean the sensor and check its wire, else call the engineer.        |
| M6b | `end_stuck`, masked | `POSITION SENSOR S1/S3` | S1 (ADAM input 2) said "truck here" for 15 minutes, so we ignore it. | A truck at that end would not be seen.                    | Look at the end, clean the sensor and check its wire, keep the booms down.           |
| M7  | `middle_stuck`      | `POSITION SENSOR S2`    | S2 (ADAM input 1) has said "truck on the bridge" for 15 minutes.     | No new truck can come in.                                 | Look at the bridge, clean the middle eye and check its wire, else call the engineer. |
| M8  | `middle_dead`       | `POSITION SENSOR S2`    | Three trucks in a row did not stop on the middle eye.                | The eye may be broken, or trucks stop in the wrong place. | Watch the next truck, check the eye, call the engineer if it happens again.          |
| M9  | `turned_away`       | `POSITION SENSORS`      | Trucks are told "bridge busy", but the bridge may be empty.          | {truck} it was turned away. An eye may be stuck.          | Look at the bridge, open `wb-controller tui` to see which of S1, S2, S3 stays HIGH.  |
| M10 | `no_vehicle`        | `ANPR CAMERA`           | No truck has come for 3 hours.                                       | Nobody may be coming. Or the camera is asleep.            | Look at the road, check the camera is on and sending plates.                         |

M6b is the plain version of the guard story: the guard's eye is stuck and says
"someone is there" when nobody is. After 15 minutes we are told to ignore it. If a
real truck stands there while the boom is open, ignoring it is dangerous, so the
operator is told to look and to keep the booms down.

## 6. Known gaps (stated, not hidden)

| Gap                                              | Why                                                      | What covers it                                                                                                                                   |
| ------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The controller is down or crash-looping          | A watchman inside the controller dies with it            | `wb-controller watchman` exits `2`. A phone alert needs the owner's decision (§8). The installer already restarts it (`restart: unless-stopped`) |
| A sign or speaker that is on but dark or silent  | The controller sees only the connection                  | Shift-start check: the operator looks at both signs, `wb-controller bench led` and `bench audio`                                                 |
| One side's camera dead while the other works     | A 3-hour silence on one side is normal at a one-way site | Possible later: per-side silence, once real traffic data exists                                                                                  |
| An end sensor stuck **low**                      | It says "nobody" and nobody notices                      | R1 records which end rose first per truck. A later message can say "the LEFT end eye has not seen a truck in 10 left-side trucks"                |
| The audio check cannot tell an unplugged speaker | `aplay` succeeds with a card present                     | `bench audio` on site. The check only proves the device opens                                                                                    |

## 7. Config (all optional, in-code defaults)

| Key                         | Default | Rule                                                                                                                                                                         |
| --------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `watchman.enabled`          | `true`  | `false` removes the watchman completely (observation only, so on is safe)                                                                                                    |
| `watchman.intervalS`        | 30      | ≥ 5                                                                                                                                                                          |
| `watchman.deviceDownAfterS` | 60      | ≥ 10                                                                                                                                                                         |
| `watchman.clearAfterS`      | 30      | ≥ 0                                                                                                                                                                          |
| `watchman.sensorStuckS`     | 900     | ≥ 60. Meant to equal `sensors.faultAfterS`, so the message and the masking happen together                                                                                   |
| `watchman.refusedAfterS`    | 600     | ≥ 60                                                                                                                                                                         |
| `watchman.noVehicleAfterS`  | 10800   | `0` (off) or ≥ 600                                                                                                                                                           |
| `watchman.reminderEveryS`   | 1800    | ≥ 60                                                                                                                                                                         |
| `watchman.quietHours`       | none    | `{from: "HH:MM", to: "HH:MM", timeZone: "Asia/Muscat"}`. The time zone is **required** when it is set and must be a valid IANA name. `from` after `to` means across midnight |

Schema is strict, so an old image crash-loops on these keys: deploy the image first,
then add keys. Rollback: remove the keys, then roll the image back (15 §1).

## 8. Decisions (answered by the owner)

1. **Phone alert: yes, WhatsApp.** The controller posts one template message to the
   Tracy gateway (`watchman.whatsapp`: `gatewayUrl`, `contentSid`, `phoneNumbers`).
   The text goes in template variable `1`. It is best effort: a failed post is logged
   (`whatsapp_rejected`, `whatsapp_error`, `watchman_push_failed`) and never touches a
   cycle. At most 20 pushes an hour. Off unless the block is set. The three values are
   masked in the boot log.
2. **Quiet hours.** `no_vehicle` stays quiet from 00:00 to 06:00 Oman time
   (`Asia/Muscat`, UTC+4). It restarts its 3 h clock when quiet hours end.
3. **Channels.** TUI, `wb-controller watchman`, `status.watchman`, the log lines, and
   the WhatsApp push.

## 9. Build plan (release W, 0.4.8)

| Area      | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code      | `application/watchman.ts` (pure, takes `Clock`, a `WatchSource` port and a sink). A source adapter in `service.ts` reads `Metrics.deviceStats`, `Metrics.last`, the sensor snapshot already taken by the idle monitor and the quarantine state. **No new hardware reads.** `application/watchman-messages.ts` holds the message book. `Metrics` gains `lastVehicleAtMs()` (any ANPR post or any sensor high). The high-since tracking of R0 is reused read-only. |
| Layering  | Nothing in `application` imports `infrastructure`. The quiet-hours time-zone conversion is done through `Intl` in the composition root and passed in as a function.                                                                                                                                                                                                                                                                                              |
| Status    | `status.watchman` (additive, `.default([])`). `STATUS` in `test/tui/fakes.ts` gains it.                                                                                                                                                                                                                                                                                                                                                                          |
| TUI       | Watchman panel at 100x30. `guidance.ts` shows it above the existing alerts.                                                                                                                                                                                                                                                                                                                                                                                      |
| CLI       | `cmd_watchman` in `deploy/wb-controller`, using the admin status route. Exit codes 0, 1, 2.                                                                                                                                                                                                                                                                                                                                                                      |
| Config    | `watchmanSchema` (strict, every key defaulted), `config.example.json`, `checkconfig.ts`, `config.test.ts`.                                                                                                                                                                                                                                                                                                                                                       |
| Version   | `VERSION` in `service.ts`, `package.json`, `test/version.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                               |
| Tests     | Group W of §10, in fake time. Message lint over the whole book. One real-service smoke test: a fake kiosk goes down and the status carries M3.                                                                                                                                                                                                                                                                                                                   |
| Docs      | 02, 06, 07, 11, 13, README, 15.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Done when | Group W passes. On wb2 the stuck sensor shows M6 after 15 minutes, then M6b when quarantine is on. On wb1 unplugging the left sign shows M1 within 2 minutes and clears after it is plugged in.                                                                                                                                                                                                                                                                  |
| Rollback  | `watchman.enabled: false`, or remove the keys and then roll the image back.                                                                                                                                                                                                                                                                                                                                                                                      |

## 10. Negative scenarios (group W)

Levels: **U** unit, **C** harness with fake clock, **I** service with real sockets,
**S** site step. **risk** is a written-down gap, not a test.

### 10.1 Devices (per side where it applies)

| ID   | Weighbridge and side | What breaks                                     | Expected                                                                          | Lvl |
| ---- | -------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- | --- |
| W-1  | any, LEFT            | LEFT sign cable pulled                          | M1 for LEFT after `deviceDownAfterS`. Cycles go on. RIGHT shows nothing           | C   |
| W-2  | any, RIGHT           | RIGHT sign down, LEFT fine                      | M1 for RIGHT only                                                                 | C   |
| W-3  | any                  | Both signs down                                 | Two M1 messages, one per side                                                     | C   |
| W-4  | any                  | Sign down for 40 s, then up                     | No message (under 60 s)                                                           | C   |
| W-5  | any                  | Sign flaps 10 s down, 10 s up for 5 minutes     | No message. If raised earlier, it clears only after `clearAfterS` of good answers | C   |
| W-6  | any                  | A sign write fails once during a cycle          | No message. Cycle continues (existing behaviour)                                  | C   |
| W-7  | any                  | Sign comes back                                 | `watchman_cleared`, TUI `fixed at HH:MM` for 10 min                               | C   |
| W-8  | any                  | Sign is on but shows nothing                    | Not detectable. **risk**. Shift-start look                                        | S   |
| W-9  | any, LEFT            | LEFT speaker fails                              | M2 for LEFT                                                                       | C   |
| W-10 | any                  | No usable audio device on the host              | M2 for both sides after 60 s from boot, details name the device                   | I   |
| W-11 | any                  | Speaker unplugged but the sound card is present | Not detectable. **risk**. `bench audio`                                           | S   |
| W-12 | any                  | A voice file is missing                         | Not a watchman message. Existing boot warning                                     | U   |
| W-13 | any                  | Kiosk off, probe fails                          | M3 STOP, raised before the first truck                                            | C   |
| W-14 | any                  | Kiosk on, answers errors                        | M3, details show the answer                                                       | C   |
| W-15 | any                  | Kiosk answers in 4.9 s                          | No message (inside the timeout)                                                   | C   |
| W-16 | any                  | Kiosk down then back                            | M3 raised, then cleared                                                           | C   |
| W-17 | any                  | ADAM unreachable                                | M4 STOP. **Only** M4: sensor, boom, M9 and M10 are held back                      | C   |
| W-18 | any                  | ADAM down 4 hours, then back                    | M4 clears. M10 does not fire at once (timers restart)                             | C   |
| W-19 | any                  | ADAM flaps                                      | One message, no storm, one reminder per `reminderEveryS`                          | C   |
| W-20 | any, LEFT            | ADAM reads fine, LEFT boom command fails        | M5 for LEFT, STOP, details show the coil                                          | C   |
| W-21 | any, RIGHT           | Same on the RIGHT coil                          | M5 for RIGHT only                                                                 | C   |
| W-22 | any                  | Both boom commands fail                         | Two M5 messages                                                                   | C   |
| W-23 | any                  | Boom does not move but the command succeeded    | Not detectable. **risk**. Boom is off today anyway                                | S   |

### 10.2 Position sensors

| ID   | Weighbridge and side | What breaks                                                                          | Expected                                | Lvl |
| ---- | -------------------- | ------------------------------------------------------------------------------------ | --------------------------------------- | --- |
| W-30 | any, LEFT end (S1)   | Stuck high 15 min, quarantine off                                                    | M6 for LEFT, CHECK                      | C   |
| W-31 | any, LEFT end        | Stuck high 15 min, quarantine on                                                     | M6b for LEFT, says booms must stay down | C   |
| W-32 | any, RIGHT end (S3)  | Stuck high                                                                           | M6 for RIGHT                            | C   |
| W-33 | any                  | Both ends stuck                                                                      | Two messages                            | C   |
| W-34 | any                  | Middle (S2) stuck high 15 min, no cycle                                              | M7 STOP                                 | C   |
| W-35 | any                  | Real truck parked on an end 20 min                                                   | Same as W-30. This is a correct alarm   | C   |
| W-36 | any                  | A truck is on the bridge for 30 min during a cycle                                   | No sensor message (a cycle is running)  | C   |
| W-37 | any                  | Sensor high 14 min 59 s, one low read, high again                                    | No message, the clock restarted         | C   |
| W-38 | any                  | A stuck end clears                                                                   | M6 clears after `clearAfterS`           | C   |
| W-39 | any                  | Middle stuck low: three `position_timeout` in a row                                  | M8                                      | C   |
| W-40 | any                  | Two timeouts, then a good truck                                                      | No M8 (a success resets the count)      | C   |
| W-41 | any                  | An end sensor stuck low                                                              | Not detected in W. **risk**, later (§6) | S   |
| W-42 | any                  | ADAM down while a sensor is "stuck"                                                  | Only M4                                 | C   |
| W-43 | any                  | All reads `unknown`, ADAM answers                                                    | Treated as W-17                         | C   |
| W-44 | any                  | Trucks refused as `pad_occupied` for 10 min, no cycle running, no sensor message yet | M9 (the symptom that wb2 showed)        | C   |
| W-45 | any                  | M6 or M7 already shown                                                               | M9 hidden (cause over symptom)          | C   |
| W-46 | any                  | Refusals during a long weighment                                                     | No M9 (a cycle is running)              | C   |

### 10.3 No vehicle

| ID   | Weighbridge and side | What breaks                                 | Expected                                                                   | Lvl |
| ---- | -------------------- | ------------------------------------------- | -------------------------------------------------------------------------- | --- |
| W-50 | any                  | No ANPR post and no sensor high for 3 hours | M10                                                                        | C   |
| W-51 | any                  | Only the ANPR posts arrive, sensors silent  | No M10 (a post counts). Refusals show M9                                   | C   |
| W-52 | any                  | Only a sensor rises, no ANPR post           | No M10 (a sensor counts)                                                   | C   |
| W-53 | any                  | Quiet hours 22:00 to 06:00 in Asia/Muscat   | No M10 inside. The 3 hours restart at 06:00                                | C   |
| W-54 | any                  | Quiet hours across midnight, DST-free zone  | Correct on both sides of midnight                                          | U   |
| W-55 | any                  | Controller restarted 1 hour ago             | No M10 until 3 hours after boot. Text says "since the controller started"  | C   |
| W-56 | any                  | Wall clock jumps                            | Durations use the monotonic clock. Quiet hours follow wall time (accepted) | U   |
| W-57 | any                  | One side's camera dead, other side busy     | Not detected. **risk**, later (§6)                                         | S   |
| W-58 | any                  | `noVehicleAfterS: 0`                        | M10 never                                                                  | U   |

### 10.4 The watchman itself and its messages

| ID   | Weighbridge and side | What breaks                                                                             | Expected                                                                                            | Lvl |
| ---- | -------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --- |
| W-60 | any                  | The watchman's own source throws                                                        | `watchman_error` logged, next tick runs, cycles untouched                                           | C   |
| W-61 | any                  | The controller is down or crash-looping                                                 | Not seen inside. `wb-controller watchman` exits 2. **risk**                                         | S   |
| W-62 | any                  | The same problem for 24 hours                                                           | One raise line, one reminder per 30 min, no per-tick log                                            | C   |
| W-63 | any                  | TUI not open                                                                            | The status field, log and command still hold the problem                                            | I   |
| W-64 | any                  | Every message in the book                                                               | At most 3 sentences, each at most 14 words, none of the banned words, side named when side-specific | U   |
| W-65 | two gates, one site  | Two controllers, two operators                                                          | Every message starts with its own `weighbridgeId`                                                   | C   |
| W-66 | any                  | Old status without `watchman`                                                           | `.default([])`, TUI does not crash                                                                  | U   |
| W-67 | any                  | Invalid keys (`noVehicleAfterS: 300`, quiet hours without a time zone, a bad zone name) | Rejected at start with the key path                                                                 | U   |
| W-68 | any                  | New keys on the old image                                                               | Old image refuses to boot. Procedure in 15 §1                                                       | S   |
| W-69 | any                  | `watchman.enabled: false`                                                               | No watchman, `status.watchman.problems` is `[]`, no log lines                                       | C   |
| W-70 | any                  | The watchman is on and a truck is being weighed                                         | Cycle timing is identical with and without the watchman                                             | C   |
| W-71 | any                  | TUI at 100x30 with five problems at once                                                | Panel fits, no overlap, the rest is scrolled or counted                                             | E   |
