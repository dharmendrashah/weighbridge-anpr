# 14. Real-world scenarios and the queue design

**Status: direction approved 2026-12-16 (D1 reversed). Revised after six design
reviews and four plan reviews. Not built.** Blockers B1 to B3 are answered. The
build is in [15](15-execution-plan.md). Where this file and 15 differ, **15 wins**.

> **v3 override (2026-12-16).** The camera sends a plate once and stops after a
> `202`; on `409`/`503` it retries every 2 s while the truck is at the gate (ANPR
> owner, from code). So the **stored queue of this file is replaced by ordered
> waiting**: the controller answers `202` only to the first live plate that may go,
> `409` to the rest, and keeps just the plates that retried in the last
> `queue.ttlS`. Wherever §2 to §7 say "queue", "called", `callTimeoutS`,
> `minSightings`, `no_show`, `429` or "rebuilt from ANPR within `queue.ttlS`", read
> 15 R2 instead. `GO` and `EXIT` are spoken, with the side named (15 R3). The
> watchman is in [16](16-watchman.md). The gates of §3.3 to §3.10 are unchanged.
> §13 lists what the plan reviews changed.

## 0. The goal

Once a vehicle has reached the bridge and **stabilised**, the kiosk must know
which vehicle it is and **weigh and print by itself**. Nobody scans anything.
The driver walks to the kiosk, takes the slip and drives off.

```
 ANPR sees plate ─► queue ─► CALLED (LED + speaker) ─► truck stops, middle sensor stable
   ─► controller pushes plate + cycleId to kiosk ─► kiosk weighs ─► kiosk prints
   ─► kiosk sends "vehicle pass" ─► EXIT ─► driver takes slip, leaves
   ─► bridge free ─► next truck CALLED
```

The only hand-over between systems is the plate and `cycleId` (controller to
kiosk) and `vehicle pass` or `vehicle failed` (kiosk to controller). **The kiosk
does not change in v1 (D5 stays).**

## 1. Site facts and assumptions

Confirmed by the owner:

- One bridge, two directions. Trucks line up on both sides.
- Drivers do not wait for a green light. The next truck pulls in as soon as the
  first moves. **The controller can only advise. It cannot enforce.**
- The ANPR camera keeps reporting a truck that stands still.
- The handover from pass to bridge clear takes 15 to 120 s and depends on faults.
- The kiosk prints **before** it sends `vehicle pass`. A print failure means no
  pass is ever sent.

ANPR facts (owner, 2026-12-16): each side has its own ANPR camera and it looks
**only at trucks coming in** on that side. It does **not** see the platform, the
exit side or a truck that has left. So queue order is **the order trucks reach
the camera**, and a truck that has rolled out of the camera's view is no longer
re-posted. The "bind on stabilise" alternative (no queue) is therefore **rejected**.

Assumptions to verify (§11): the camera re-posts queued trucks while they stand in
view **and keeps doing so after the answer changes from 409 to 202** (the week of
logs was recorded under 409 and cannot prove this); sensors cannot tell trucks
apart; a waiting truck may sit on an end sensor.

**Barriers (B1, answered 2026-12-16).** The barriers and the ADAM relays are
installed and the relays receive the pulses. The **boom itself is switched off
on site** and can be switched on at any time. So the controller keeps pulsing
the relays exactly as docs 01 to 03 describe, and **no `barrier.enabled` flag or
no-op adapter is needed**. Today the LED, speaker and kiosk are the only things
steering drivers. When the booms are switched on, the entry gate in §3.4 and the
01 §8 rule (never open toward an occupied platform) become real, so the call
gate must be right **before** the booms are turned on. **The controller cannot
see the boom switch**, so "booms stay off" is a procedure, not a control. 15 §7.3
is the gate: booms-on needs a written design review (a shared exit boom lets the
opposite queue drive in), `faultAfterS: 0` and a repaired sensor.

## 2. Principles

1. **The queue is advisory.** It decides whose plate is pushed, not who drives in.
2. **One `bridgeFree` rule** (§3.3) for idle start, cycle end and side change.
3. **The controller never judges business.** No weight retry, no plate repair,
   no re-queue for business reasons. It reports state and asks the operator.
4. **Fewer messages and fewer timers.** Every timer here is named and in config
   (§6). Anything not listed is not built.

## 3. The model

### 3.1 Queue entries

| Rule                         | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One queue                    | FIFO across both sides. In memory only (D4, persistence stays out; D1 is the reversed one).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Identity                     | `cycleId` is minted at enqueue and kept to completion. A re-post returns the same id.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Dedupe                       | A real plate is one entry across both sides. The same plate on the other side while queued, active or leaving returns the existing entry and logs `side_conflict`. Placeholder plates are keyed `(placeholder, side)`, one entry each. Matching is the **exact normalised key** only. There is no O/0, I/1 or S/5 merging: it can merge two real trucks and one is then never called.                                                                                                                                                    |
| Expiry                       | `queue.ttlS`, refreshed by every re-post. **Not applied once the entry is called.** **Paused while that side's ANPR is silent** (no post of any plate on that side for `queue.ttlS`): the TTL clock freezes and resumes after the first post, so an outage does not empty the queue and one dead camera does not expire the other side. A sighting counts only if it is at least 1 s after the previous one (not an HTTP retry). A burst of old buffered plates after an outage costs at most one ghost head, bounded by `callTimeoutS`. |
| Overflow                     | At `queue.max` the **newest** entry is refused `429 queue_full`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `202` body                   | `{cycleId, state}`, `state` is `queued`, `active` or `leaving`. Informational. **ANPR must not act on `state`.**                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Refusals left                | `400`, `401`, `429 queue_full`, `503`. No `409`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Hold, relay unsafe, shutdown | Enqueue still succeeds. These only **pause calls**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### 3.2 No revisit guard

The camera sees only inbound trucks, so a leaving truck is not re-read, and
`recentVehicleWindowS` goes away with nothing in its place. R1 logs every plate
that is queued again within 120 s of its own pass. If that count is not zero after
a month of data, a guard is added then. After a `no_show` the plate is simply
dropped and re-enters when ANPR posts it again.

### 3.3 `bridgeFree` (for a head H)

> The middle sensor is **stable low for `clearStableMs`**, **and** H's **exit end**
> sensor is low. H's **own entry-end** sensor is ignored **only while it is
> `high`**: an `unknown` own entry end still blocks, because `unknown` is never
> low. Sensors in quarantine (§3.9) are ignored. The function returns
> `{free: true}` or `{free: false, reason}` (`middle_high`, `exit_end_high`,
> `sensors_unknown`) so the TUI can say why nobody is called.

Entry end and exit end depend on the side (§3.10). The mapping is **fixed by the
order of `sensors.ends`**: `ends[0]` is the **LEFT** end (S1) and `ends[1]` is the
**RIGHT** end (S3), as drawn in [02 §1](02-hardware.md). No new config key. **With
`queue.enabled`, `ends` must have exactly two entries or the service refuses to
boot** (no silent degrade). The side mapping is not used by today's code, so a
**manual edit that removes one index from `ends`** (the wb2 workaround) is safe
now. **It must be reverted to two entries before 0.6.0 is enabled.** The quarantine (§3.9) masks a sensor
and never edits `ends`, so it keeps the mapping.

### 3.4 Previous occupant and the call gate

The dispatcher tracks the previous occupant: `none`, `passed(side)`,
`aborted_present`, `unknown`.

| Previous outcome                           | Head on the same side                                 | Head on the other side                                                                                                                                                                                 |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `none` (idle)                              | `bridgeFree`                                          | `bridgeFree`                                                                                                                                                                                           |
| `passed`                                   | `bridgeFree`, and at least `handoverS` since the pass | the same, **and** the head's entry end has read **low once since the pass**, **and** `sideChangeGapS` since the middle went low (§3.10). All must hold, so the wait is the latest of them, not the sum |
| `aborted_present` (see the map below)      | `bridgeFree`, or operator **Call next**               | same                                                                                                                                                                                                   |
| `unknown` (boot, restart, emergency macro) | `bridgeFree`, or operator **Call next**               | same                                                                                                                                                                                                   |

Abort reason to occupant: `weighment_failed`, `weighment_timeout`,
`position_timeout`, `kiosk_unreachable`, `clear_timeout`, `operator_reset`,
`internal_error`, `shutdown` and any barrier fault give `aborted_present`.
`vehicle_left` gives `none` (the platform was seen empty). Calls stay
**paused** (not "held": the word _held_ is the operator HELD flag of 13 §3).

**There is no timer-only call.** A "middle low once plus time" path was in the
first draft. It was removed: it can call a truck onto a trailer. If the middle
sensor never drops within `handoverMaxS`, the controller **alerts the operator**
(`Bridge not clearing`) and waits. It never calls by itself.

### 3.5 Positioned

The middle sensor is stable high for `positionStableMs`, **and** a truck is
called. If the middle sensor was already high when the call was made, the truck
is accepted once `bridgeFree` held **before** it rose. A middle sensor that
stayed high from truck A to truck B never counts as positioned. `no_show` never
fires while the middle sensor is high. It shows the operator `PULLED IN EARLY`.
`callTimeoutS` **ends when the middle sensor first reads high after the call**,
not when any sensor does: a head waiting on its own entry end must still time out
(`no_show`).

### 3.6 Identity at stabilise (information, not a block)

The camera only sees trucks coming in, so a truck that has rolled onto the bridge
is no longer re-posted. "The called plate must be seen again" would stop every
normal weighment, so it is **not** used. A plate reaching the camera after the call
is normal in a convoy, so it raises **no alert** either.

- The TUI shows `Bridge holds 7052, called 40 s ago, camera last saw 8815`.
- The sign `7052 KIOSK` lets the driver see whether the number is theirs.
- R1 **records which end rose first** after each call. If the data shows the
  exit end rising first (a wrong-direction truck), a block (do not push, ask the
  operator) is added in a later release. It is not built now.

### 3.7 End of cycle

- The cycle **finishes at the pass**. `cycleFinished` fires then. The exit
  barrier still pulses at the pass (the boom is off today, the relay still
  receives it).
- A coordinator-owned `Leaving` record then tracks the handover until
  `bridgeFree`. `handoverMs` is reported when that happens, by its own event.
- Late-pass memory is kept **per `cycleId`** and survives later cycles (03 §7
  clears `lastAbort` when a new cycle starts: that changes). A late pass for an
  old cycle is **logged and recorded only**. It never pulses the exit relay while
  another cycle or a call holds the slot. When the kiosk sends no `cycleId`, the
  match is the number plus the latest unreleased cycle with that number.
- **Intrusion during weighing:** the exit end reading high while a truck is being
  weighed raises `CHECK WEIGHT` and an operator alert. Nothing else changes.
- After any abort other than `vehicle_left`, calls are held per §3.4.

### 3.8 Failure outcomes in v1 (no kiosk change)

| Event                                                    | Result                                                                                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kiosk `vehicle failed`                                   | Cycle aborts `weighment_failed` as today. Calls paused (§3.4). The sign shows `<plate> WAIT` (§5).                                                    |
| No pass within `weighmentTimeoutS` (**300 s**)           | Abort `weighment_timeout`. Calls paused.                                                                                                              |
| Kiosk unreachable after the push attempts                | Abort `kiosk_unreachable`. Calls paused.                                                                                                              |
| Kiosk probe fails while idle                             | **No gate.** TUI shows `Kiosk not answering`. A call still goes out and the push failure aborts as above, so a stale probe can never freeze the site. |
| Operator reprints at the kiosk and the pass arrives late | Late-pass memory accepts it by `cycleId`.                                                                                                             |

`data.reason` on `vehicle failed` is an **optional later** enhancement.

### 3.9 Sensor quarantine (owner rule: high for more than 15 minutes is faulty)

An **end** sensor that reads `high` continuously for `sensors.faultAfterS` is
marked **faulty** and read as `low` by every consumer. It is never deleted from
`sensors.ends`, so the side mapping is kept. **The default is `0` (off).** The
owner enables it per site in `config.json`, because the controller cannot see the
boom switch and a masked sensor must never coexist with live booms.

| Rule             | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clock            | Counts only reads taken while **no cycle is running**. "Running" is an active cycle whose state is not `ADMITTING` (every ANPR re-post briefly makes a cycle `ADMITTING`, and that must not stop the clock). A read taken while a cycle is running **clears** every pending high-since, so a truck on the bridge never starts it. `Leaving` (0.6.0) is not "running", so a sensor that sticks after a pass still starts the clock. |
| Reset            | Any `low` or `unknown` read restarts the clock. A flap shorter than the poll (idle poll is 5 s) cannot be seen, by design. A chattering sensor that reads low between highs never quarantines.                                                                                                                                                                                                                                     |
| Masking          | Only `high` is masked. A masked end that reads `unknown` stays `unknown` (an ADAM outage never becomes `low`). Masking applies during cycles too, or the clear check would wait forever on the stuck sensor.                                                                                                                                                                                                                       |
| Recovery         | The first `low` read, then a `low` read at least `cycle.clearStableMs` later. Then the end is raw again and a new fault needs another full period.                                                                                                                                                                                                                                                                                 |
| Middle sensor    | Never masked. High for `faultAfterS` with no cycle running raises `Middle sensor high` to the operator and calls nobody. Today the operator can only watch it. After 0.6.0 **Call next** is the way out. A middle stuck low gives `position_timeout` and paused calls, with no repeated calls.                                                                                                                                     |
| Both ends masked | The middle sensor alone decides. Warning logged.                                                                                                                                                                                                                                                                                                                                                                                   |
| Visibility       | Status carries `sensors.faulty` (`label`, `sinceMs`) and `sensors.suspect` (`label`, `highForMs`, `faultInMs`). The TUI shows a permanent banner while any end is masked: `S3 masked, high for 32 min. Booms must stay off.` One log line `sensor_faulty` and one `sensor_recovered`, never per poll.                                                                                                                              |
| After a restart  | The clock restarts. A stuck sensor costs another `faultAfterS` of waiting. State is **not** persisted (a restart happens only on a release or a power loss). The TUI says `high for X, masked in Y`.                                                                                                                                                                                                                               |
| Safety cost      | A masked end hides a real vehicle (a breakdown parked on the end). **This is the owner's accepted trade while booms are off.** With booms on, `faultAfterS` is set to `0`, and a stuck sensor is then handled by an operator-confirmed mask, never by a timer (15 §7.3).                                                                                                                                                           |

### 3.10 A bidirectional bridge

Trucks come from **LEFT or RIGHT**. Each side has its own ANPR camera (inbound
only), LED sign, speaker and boom. A truck from LEFT **enters** at the left end
and **exits** at the right end, and the right boom is its exit barrier (and the
entry barrier of the RIGHT queue).

| Truck from | Entry end / barrier | Exit end / barrier | LED and speaker used                               |
| ---------- | ------------------- | ------------------ | -------------------------------------------------- |
| LEFT       | left                | right              | left sign for `GO`, `KIOSK`, right sign for `EXIT` |
| RIGHT      | right               | left               | right sign for `GO`, `KIOSK`, left sign for `EXIT` |

- **Same side as the previous truck:** the head follows behind it. It needs the
  middle low and its exit end low (the previous truck has cleared that end).
- **Opposite side:** the head would drive **toward** the previous truck's exit
  end, so it is the head-on case (S4). The gate is in §3.4: `bridgeFree`,
  `handoverS`, `sideChangeGapS` (10 s) after the middle went low, and the head's
  entry end read **low once since the pass** (the previous truck's tail may sit on
  it). If that end never reads low the operator is alerted and uses Call next:
  never a timer alone.
- **Shared boom:** the exit pulse for a LEFT truck opens the right boom, which is
  also the RIGHT queue's entry boom. A waiting RIGHT driver can drive in at once.
  This is the head-on risk with booms **on**. It is a design gate in 15 §7.3 and
  is not solved by the call gate.
- **Both queues are full:** strict FIFO across both sides (one bridge). It
  zig-zags and each side change costs the gap above. **Same-side batching**
  (call up to N trucks from one side while the other side's oldest has waited
  under a limit) is a later option, decided from `handoverMs` data.
- **The two cameras never see each other's trucks.** The same plate seen on both
  sides at once is one entry (`side_conflict`, §3.1).
- **Each sign shows what its own approach needs** (§5). The exit-side sign shows
  `EXIT` only for the truck leaving past it, and `STOP` to the queue waiting there.

## 4. Scenarios

Each row: what the driver sees, what the controller does, what the operator
does, and the **done-when** check used in testing.

### S1. A convoy of three on one side

- **Driver:** A sees `7052 GO`. B and C see `STOP` (no number).
- **Controller:** all three queued, called in order after `bridgeFree`.
- **Operator:** nothing.
- **Done when:** three trucks, three cycles in order, no operator touch, no
  refusal logged.

### S2. The next driver pulls in before the first has left (the original case)

- **Driver:** B rolls forward as A moves.
- **Controller:** A's cycle ended at the pass. B is not positioned until the
  middle sensor was stable-low once and B then rises (§3.5). If the middle never
  drops, the operator gets `Bridge not clearing` at `handoverMaxS`.
- **Done when:** no weighment is ever pushed under A's plate for B's weight; a
  never-clearing bridge raises the alert and makes no call.
- **Residual risk:** two trucks truly bumper to bumper with no sensor gap. Only
  the kiosk weight and the operator can see it. The TUI shows `CHECK WEIGHT`
  whenever the handover took longer than `handoverS` plus 30 s.

### S3. A truck waiting at the edge sits on an end sensor

- **Controller:** enqueue never reads sensors. The call gate ignores the head's
  own entry-end sensor (§3.3).
- **Done when:** the wb2 pattern (`middle low`, `ends[0] high`, no cycle) no
  longer blocks a call, and a truck is weighed.
- **B2 (answered):** the owner's rule is that a sensor high for more than
  **15 minutes** is faulty and must be ignored. A waiting truck is called long
  before that. §3.9 turns this rule into automatic quarantine.

### S4. Trucks on both sides

- **Driver:** the exit-side sign shows `STOP`, not `EXIT`, for the opposite
  queue. `EXIT` shows only on the sign facing the leaving truck.
- **Controller:** strict FIFO, and a side change needs `bridgeFree` (§3.4).
- **Done when:** a test with opposite-side heads never calls before
  `bridgeFree` plus `sideChangeGapS`.
- **Note:** strict FIFO zig-zags between sides and each change costs a clear.
  Same-side batching is a later option, decided from measured data.

### S5. Wrong, repeated or ghost plates

- **Controller:** dedupe (§3.1). A ghost on an idle bridge is called quickly, so
  a call needs **N sightings** (`queue.minSightings`, 2) first. A called plate
  that never arrives is dropped by `callTimeoutS` (§6) and dropped. The
  plate re-enters when ANPR posts it again.
- **Operator:** **Skip** drops an entry. There is no edit, merge or remove.
  Look-alike characters are not merged (§3.1).
- **Done when:** a placeholder flood fills at most one entry per side.

### S6. The same truck returns

- **Controller:** no guard (§3.2). The camera does not re-read a leaving truck.
- **Done when:** loaded then empty on the same plate is two cycles with two ids.

### S7. The happy path, with timings

| Step             | Driver sees / hears           | Controller                                          | Typical time |
| ---------------- | ----------------------------- | --------------------------------------------------- | ------------ |
| Called           | `7052 GO`, speaker `GO`       | LED, speaker                                        | 0 s          |
| Drives on, stops | `7052 KIOSK`, speaker `KIOSK` | middle stable, push (plate check is an alert, §3.6) | 10 to 50 s   |
| Weigh and print  | nothing                       | waits                                               | 20 to 60 s   |
| Pass             | `EXIT`, speaker `EXIT`        | cycle finishes                                      | 0 s          |
| Leaves           | `STOP` for the next           | `Leaving`, `bridgeFree`                             | 15 to 120 s  |

`handoverMs`, `weighmentMs` and `callToPositionMs` are measured per cycle, with
p50 and p95 in the Performance pane. We tune `handoverS` from this.

### S8. The slip did not print

- **Controller:** no pass arrives. After `weighmentTimeoutS` (300 s), or at
  `vehicle failed`, the cycle aborts (§3.8) and calls are held.
- **Driver:** the sign shows `<plate> WAIT` (18 characters at most, within the
  20 limit). The speaker says the `OPERATOR` clip once. The kiosk screen is
  the right place for print messages.
- **Operator:** gets an audible alert at `cycle.attentionS` (60 s). Reprints at
  the kiosk. The late pass, if sent, is accepted by `cycleId`. Otherwise the
  operator uses **Reset** (existing). Calls resume at `bridgeFree`.
- **Done when:** a print failure never calls the next truck onto the bridge.

### S9. The weighment is wrong or incomplete

- **Controller:** no automatic retry (cut). `vehicle failed` aborts as in S8.
  A pass whose `cycleId` does not match the active one is refused. The TUI
  shows `Kiosk answered for X, the bridge holds Y`.
- **Done when:** a mismatching `cycleId` never releases a cycle.

### S10. Called but never arrives, or stops half on the bridge

- **Controller:** `callTimeoutS` runs until the **middle** sensor first reads high (§3.5). After it
  the entry is dropped as `no_show` and the next is called, **unless the middle
  sensor is high** (§3.5). After arrival, `positionTimeoutS` bounds the rest.
  The `GO` text is on the sign only (§5).
- **Driver reverses off and returns:** abort `vehicle_left`. The plate
  is dropped and re-enters when ANPR posts it again.
- **Done when:** a no-show costs at most `callTimeoutS`, once.

### S11. The kiosk is down

- **Controller:** §3.8. There is **no kiosk gate**. A call still goes out and the
  push failure aborts the cycle, so a stale probe cannot freeze the site. The
  queue is kept. The TUI shows `Kiosk not answering`.
- **Done when:** a failed probe never stops a call, and a failed push never calls
  the next truck onto the bridge.

### S12. The impatient driver and the double pass

- **Leaves before the pass:** abort `vehicle_left`, `INCOMPLETE 7052` to the
  operator. No automatic re-queue at the head (cut).
- **Two passes for one cycle:** the second returns `409` as today and is
  ignored. It never releases the next truck.
- **Slip taken, truck sits on the bridge:** `PLEASE LEAVE` is **not** a separate
  clip. The `EXIT` clip is played once. If the truck stays past `handoverMaxS`
  the operator is alerted.

### S13. Controller restart or power loss

- **Controller:** the queue rebuilds from ANPR within `queue.ttlS`, and the order
  may change (the TUI says so after a restart). The previous occupant is
  `unknown`, so calls wait for `bridgeFree` or **Call next**. The LED shows a neutral
  message at start-up and on shutdown. A cycle in progress is lost, as today.
- **Done when:** after a restart with a truck on the bridge, no truck is called
  until the bridge is clear.

### S14. Night, rain, trailers

- A trailer gap can drop the middle sensor mid-vehicle. `bridgeFree` needs the
  low to be **stable for `clearStableMs`**, not a blip. Add one long-trailer
  case to the commissioning test.
- Dirty plates and dropouts are handled by the pause-on-ANPR-silence rule and by
  `queue.minSightings`.

## 5. Driver messages

One sign and one speaker serve a whole side, so messages address **the road**,
not one driver. The sign is a Huidu 90x90 cm multi-line sign
(LH-LED-10 LINE). The controller's telnet protocol writes **two rows**
(`!row1@row2`, [02 §4](02-hardware.md)) and that stays. Row 1 is the plate (or
the word), row 2 is the action word. The owner says the sign takes **at most 20
characters** and copes with the rest itself. So every text is kept to 20
characters or fewer, a longer plate is truncated to 20, and `MAX_TEXT` in
`telnet-led.ts` goes from 30 to 20. No config key and no site measurement.

| State                               | LED (side facing the truck)            | Speaker, once          |
| ----------------------------------- | -------------------------------------- | ---------------------- |
| Called                              | `<plate> GO`                           | `GO` for that side     |
| Stable on the bridge                | `<plate> KIOSK`                        | `KIOSK`                |
| Waiting trucks (same side)          | `STOP`                                 | none                   |
| Opposite queue while a truck leaves | `STOP`                                 | none                   |
| Pass done                           | `EXIT` (only the leaving truck's side) | `EXIT`, the side named |
| Print, weight or kiosk problem      | `<plate> WAIT`                         | `OPERATOR`             |

Rules:

- A **per-side LED arbiter** is the **only** LED writer. It writes on change.
  Priority: `GO`, then `EXIT`, then `WAIT`/`CLOSED`, then `STOP`, then clear.
- The sign is a two-row write (`!row1@row2`): row 1 is the plate, row 2 the word.
  The plate is truncated, never the word. Non-ASCII is sent as `?`.
- **The speaker has one output and cannot address a side.** `GO` and `EXIT` would
  be heard by the opposite queue, which does not wait for lights. The owner decided
  (15 R3) that **all four are spoken for now**, and each clip **starts with the side**
  (`goLeft`, `goRight`, `exitLeft`, `exitRight`, `kiosk`, `operator`). `exitLeft`
  means the truck **exits toward the left** (it came from the right). Priority
  `OPERATOR` > `KIOSK` > `EXIT` > `GO`: a lower clip arriving while a higher one
  plays is dropped, a higher one stops what plays. Each plays **once**. One file per
  clip holds Arabic, then Hindi, then English, under 8 s (`audio.playTimeoutMs` 10 s).
- The shutdown and start-up message is `STOP`. Today's code skips the LED clear
  on shutdown on purpose (07 §4), so a stale text is cleared by the start-up write.
- `STAY - WEIGHING` and `PLEASE LEAVE` are cut. The kiosk screen carries
  weighing and print messages.

### 5.1 Clip text (generic Modern Standard Arabic, no Omani speaker is available)

| Id         | English                             | Hindi                          | Arabic (generic, simple)     |
| ---------- | ----------------------------------- | ------------------------------ | ---------------------------- |
| `KIOSK`    | Stop. Go to the kiosk.              | रुकिए। कियोस्क पर जाइए।          | قف. توجّه إلى الكشك           |
| `OPERATOR` | Wait at the kiosk. Operator coming. | कियोस्क पर रुकिए। ऑपरेटर आ रहा है। | انتظر عند الكشك. المشغّل قادم |

Review notes folded in: "platform" is replaced by "weighbridge" or "कांटे"
(a railway word to drivers); "انزل" (get down) is wrong for a truck. The owner
has no Omani speaker (2026-12-16), so the Arabic is **plain Modern Standard
Arabic** that every Arab driver understands, with no dialect words. The
languages are **Arabic, then Hindi, then English**, in that order (owner,
2026-12-16). No Urdu. `audio.clips.moveForward` stays in the schema as the legacy and test clip (a strict config must not break).

## 6. Timers and config

All new keys have in-code defaults, so an old `config.json` works on the new
image. **The schema is strict, so the reverse is not true: an old image crash-loops
on a new key.** Order: deploy the image first, then add keys. To roll back, remove
the new keys first (15 §1).

| Key                    | Default | Meaning                                                                | Rule                           |
| ---------------------- | ------- | ---------------------------------------------------------------------- | ------------------------------ |
| `queue.max`            | 20      | newest refused beyond this                                             | ≥ 1                            |
| `queue.enabled`        | false   | switches on the whole queue model (handover, queue, lifecycle)         | needs `ends` of two entries    |
| `queue.ttlS`           | 60      | entry expiry                                                           | ≥ 10                           |
| `queue.minSightings`   | 2       | posts needed before a call                                             | ≥ 1                            |
| `queue.callTimeoutS`   | 40      | call to the middle sensor first reading high                           | ≤ `cycle.positionTimeoutS`     |
| `cycle.weightCheckS`   | 30      | `CHECK WEIGHT` when the handover exceeded `handoverS` plus this        | ≥ 0                            |
| `cycle.sideChangeGapS` | 10      | extra wait before a head on the other side enters (§3.10)              | ≥ 0 (06 amended)               |
| `cycle.handoverS`      | 15      | earliest next call after a pass (**replaces `cooldownAfterReleaseS`**) | < `handoverMaxS`               |
| `cycle.handoverMaxS`   | 120     | alert only, never an auto call                                         |                                |
| `cycle.attentionS`     | 60      | operator alert after an abort                                          |                                |
| `sensors.faultAfterS`  | **0**   | end sensor high this long with no cycle running is masked. 0 = off     | 0 or ≥ 60 (and ≥ 3 idle polls) |
| `led.maxText`          | n/a     | **not a key**: `MAX_TEXT` is a code constant, 20                       |                                |

Kept unchanged: `positionStableMs`, `clearStableMs`, `positionTimeoutS` (180),
`weighmentTimeoutS` (300), `clearTimeoutS`, late-pass window (900 s).
`recentVehicleWindowS` and `cooldownAfterReleaseS` are **honoured while
`queue.enabled` is false** and **ignored with a boot warning once it is true**
(`handoverS` replaces the cooldown). They are removed one release later.

## 7. Operator controls

The operator is at the bridge (B3), so the set is small and maps onto what exists.

| Action    | Is                                 | Rule                                                                                                                                                                                                                  |
| --------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reset     | existing `operator_reset`          | After it, the next call needs `bridgeFree` or Call next.                                                                                                                                                              |
| Skip      | Reset **plus** drop the head entry | One code path. A stale entry id returns `stale_entry`.                                                                                                                                                                |
| Call next | call the head now                  | No cycle running only (`not_allowed_in_state`). Typed confirmation as for `F`, and a **second** confirmation if the middle sensor is high. Also the way out of `unknown`, `aborted_present` and `Middle sensor high`. |

Cut: edit plate, remove by id, Release with a reason code, a kiosk gate. A wrong
plate is fixed with Skip. Every action is logged with time and reason. Keys must
not clash with those in 13 §3 (`F X S R L B E H K G T P Q` are all used).

## 8. What this reverses or changes

| Decision or doc                                                               | Change                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **D1** no queue                                                               | **Reversed.** In-memory queue, no persistence.                              |
| **D2** no ready state                                                         | **Partly reversed.** `202.state` is informational, ANPR must not act on it. |
| **D6** queue order not our concern                                            | **Reversed.** One global FIFO.                                              |
| **D5** kiosk unchanged                                                        | **Kept** in v1. `data.reason` is optional later.                            |
| D3 relay guard (03 §5, 02 §3)                                                 | Unchanged. (The relay guard is not D3 in 01. D3 there is the speaker.)      |
| 01 §8 success criterion 1 (one `202`, one `409`)                              | Replaced by the done-when checks in §4.                                     |
| 03 §4 "no LED or audio in steps 3 to 6", 04 §8 "no queue, no repeated prompt" | Reversed for the messages in §5 only.                                       |

Docs to update per release: see 15 §8 (README, 01 to 13, the drawio). New questions are numbered **Q20**
and up in doc 11.

## 9. Code impact (summary)

`cycle-coordinator.ts` (enqueue, dispatcher, `Leaving`), `cycle-workflow.ts`
(cycle ends at the pass, fresh-rise, no detached LED/audio), `admission-policy.ts`
(`busy`, `cooldown`, `recent`, `side_mismatch` removed, a call-readiness policy
added), `domain/cycle.ts` (injectable `cycleId`), `public-server.ts` and
`schemas.ts` (`202` body, `429`), `config/schema.ts` (new strict keys with
defaults), `idle-monitor.ts` and `device-probe.ts` (gate on busy or leaving, and **run
while the queue is non-empty and no cycle runs**), `aplay-audio.ts` and the LED path (arbiter, clips), `metrics.ts` (p50,
`handoverFinished`), admin contract and TUI (queue pane, keys, `API_VERSION`).
Barrier steps are unchanged. The sensor quarantine (§3.9) is a decorator in the
application layer, `QuarantineSensors(MeteredSensors(AdamSensors))`.

## 10. Build order

Replaced by [15 §2](15-execution-plan.md): R0 quarantine (0.4.7), R1 observe
(0.5.0), R2 handover, queue and lifecycle behind one flag (0.6.0), R3 driver
outputs (0.7.0). The earlier six-slice order is dropped: its slices 2 to 4 could
not be released alone (a queue without `no_show`, Skip and the pause gates freezes
on the first ghost truck).

## 11. Site checks before building

| Assumption                                                                               | Cheap check                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| The camera re-posts every queued truck, including the 2nd to 4th                         | One week of ANPR logs including night and rain. List posts per plate and gaps over 60 s.                                                          |
| The middle sensor drops between trucks, and a waiting truck is what raises an end sensor | Overlay sensor traces on CCTV for about 20 cycles, including 5 trailers and 5 bumper-to-bumper. Walk a truck to the edge and read the TUI.        |
| The text is readable at the cab                                                          | `wb-controller bench led left "7052 GO"` and `"STOP"`, read from 20 m back.                                                                       |
| The ANPR keeps re-posting under `202`                                                    | **Ask the ANPR owner in writing** what the client does on a 202, and check the shadow queue of R1. The old logs were recorded under 409.          |
| Drivers see, hear and obey the signs                                                     | Watch one day and one night shift. Count trucks that move before `GO`. Ask 10 drivers what they understood. Measure the speaker level at the cab. |

## 12. Open items

**Blockers: all answered 2026-12-16**

- **B1.** Barriers and relays exist. The boom is switched off and can be
  switched on at any time (§1). No flag needed.
- **B2.** A sensor high for more than 15 minutes is faulty and is ignored
  (§3.9). wb2 has one high for more than 30 minutes today.
- **B3.** The operator is next to the weighbridge for manual support, so
  **Call next**, **Release** and `CHECK WEIGHT` are workable (§7).

**Other**

- Q20. **Answered.** Arabic, then Hindi, then English. No Omani speaker: generic
  Modern Standard Arabic is used (§5.1).
- Q21. **Answered.** The kiosk owner can add `data.reason` to `vehicle failed`
  **later, not now**. v1 does not need it.
- Q22. **Answered.** The sign takes at most 20 characters. `MAX_TEXT` becomes 20.
- Q23. **Answered.** The code has no side logic. The rule is the order of
  `sensors.ends`: `ends[0]` is LEFT, `ends[1]` is RIGHT (§3.3). Both sites use
  `[2, 0]`, so input 2 is the left end and input 0 is the right end. A wiring
  check is in 15 §7.2.
- Q24. Sensor fault handling is built first (R0, 0.4.7, default off).
- Q26. Which site enables `faultAfterS` first, and what does the owner do with a
  stuck sensor once booms are on? (15 §7.3.)
- Q27. What does the ANPR client do on a `202`? Needed before 0.6.0 is enabled.
- Q25. **Rejected by the owner.** Binding the oldest live plate on stabilise
  needs a camera that sees the platform. The ANPR only watches trucks coming in.

## 13. Changes made by the plan reviews (2026-12-16)

Quarantine default **off**, clock semantics fixed (§3.9). Releases merged to four
(§10). **Cut:** look-alike matching, revisit guard, kiosk gate, edit and remove,
Release, `CHECK PLATE` as an alert, `GO` and `EXIT` audio, the five-priority
arbiter beyond a simple order. **Added:** side-change entry-end rule, per-side ANPR
silence, `callTimeoutS` on the middle sensor, exit-end intrusion alert, STALLED
watchdog (15 R2), entry-end-first capture (R1), `ends` must have two entries,
booms-on design gate (15 §7.3).
