# 17 — Detection sensor to controller: brief for the peer

Purpose: explain how the detection sensors (model **AX1-3**) reach our controller
through the **Advantech** I/O box, and agree what must be checked on site. Written to be
sent as is.

## 1. What is confirmed and what is not

| Item                                              | Status                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Controller talks to an Advantech **ADAM** I/O box | Confirmed (Modbus TCP, port 502, unit id 1)                                                                  |
| ADAM model number                                 | **Not recorded in our docs or config.** "7300" is not a name we have. Read it off the box label and send it. |
| Sensor model AX1-3                                | **Not recorded in our docs or config.** Send its datasheet and the output type (see §5).                     |
| Sensor wiring to the ADAM, electrically           | **Not known to us.** We only know which ADAM input each sensor reads (§3).                                   |
| Sensor-to-input map at wb2                        | Confirmed in `config.json` and by live reads                                                                 |
| Sensor-to-input map at wb1                        | **Assumed** the same as the reference site, to verify                                                        |

We will not guess the electrical part. It is the peer's to confirm on site (§5).

## 2. The path, end to end

```
 AX1-3 sensor ──(wire)──► ADAM digital input (DI) ──(Modbus TCP, LAN)──► wb-controller (Jetson/PC, Docker)
     S1 / S2 / S3            DI2 / DI1 / DI0            172.19.22.22:502         reads, then decides
```

1. The sensor switches its output when a vehicle is in front of it.
2. The ADAM reads that as a digital input, `1` (high) or `0` (low).
3. The controller opens one TCP connection to the ADAM and sends Modbus **function
   code 02 (read discrete inputs)**. One request returns S1, S2 and S3 together, so the
   three values are from the same instant.
4. **High means a vehicle is there. Low means clear.** If the read fails the value is
   `unknown`, never `low`, so a dead link cannot look like an empty bridge.

The same ADAM also drives the booms (coils 16 and 17, function code 05). Sensors never
share a wire with the booms.

## 3. Sensor map (what our software reads)

| Sensor | Place     | Role                                  | Discrete input (0-based) | ADAM label |
| ------ | --------- | ------------------------------------- | ------------------------ | ---------- |
| S1     | LEFT end  | Entry or exit, a truck is at the end  | 2 (wb2)                  | DI2        |
| S2     | Middle    | "Stop here", truck is on the platform | 1                        | DI1        |
| S3     | RIGHT end | Entry or exit, a truck is at the end  | 0 (wb2)                  | DI0        |

Addresses are 0-based on the wire. The ADAM manual lists the same point 1-based (DI0 is
`00001`). They are set in `config.json` (`sensors.middle`, `sensors.ends`), so a different
wiring is a config change, not a code change. `ends[0]` is LEFT (S1), `ends[1]` is RIGHT (S3).

## 4. How the controller uses the signal

| Setting                      | Value  | Meaning                                                             |
| ---------------------------- | ------ | ------------------------------------------------------------------- |
| `sensors.pollIntervalMs`     | 100 ms | Read rate while a cycle runs                                        |
| `sensors.idlePollIntervalMs` | 5 s    | Read rate when idle, logs changes only                              |
| `cycle.positionStableMs`     | 5 s    | S2 must stay high this long before a truck counts as positioned     |
| `cycle.clearStableMs`        | 3 s    | All sensors must stay low this long before the bridge counts clear  |
| `sensors.faultAfterS`        | 900 s  | An end sensor high for 15 min with no truck is ignored and reported |

Consequences for the sensor: it needs a **steady** output while a truck stands there (no
flicker), and a clean low when nothing is in front of it. A flapping S2 looks like trucks
coming and going. We never ignore S2, because then we could not see a truck on the
platform.

## 5. What the peer must confirm on site

Send back a photo or a line for each.

1. **ADAM model** (label on the box) and firmware, and its IP.
2. **AX1-3 output type**: NPN, PNP, relay or dry contact, and the supply voltage.
3. **Wiring**: which terminal on the ADAM each sensor wire lands on (DI0, DI1, DI2), common (DI COM) wiring, and the supply for the sensor.
4. **ADAM input mode**: dry contact or wet contact, matching the sensor output. A mismatch reads stuck high or stuck low.
5. **Sensor logic**: "high when a vehicle is present" (normally open) or the reverse. Our software expects high for present.
6. **Mounting**: height, distance and angle to the vehicle, and what is in the beam when the bridge is empty (dust, water, a wall, a boom arm).
7. **Cable run**: length, shield, and whether it runs beside power or motor cables.
8. **LED on the sensor itself**: does it light when you wave a hand in front of it.

## 6. How to verify it together

Run on the controller host. All of it is read-only.

1. **Bridge empty.** `timeout 4 wb-controller bench sensors`. Expect all three low.
2. **Cover one sensor by hand**, one at a time. Expect only that sensor high, and the
   right one: S1 left end, S2 middle, S3 right end. A swapped pair means the wiring or
   `config.json` is crossed.
3. **Drive a truck on slowly.** S2 must go high and stay high while the truck stands.
4. **Watch the log**: `wb-controller logs -f` shows `platform_occupied` and
   `platform_clear`. Flapping there means a loose wire, a bad mount or a noisy cable.
5. **Pull the ADAM cable.** The controller must show `adam_offline` and read `unknown`,
   never clear.

Never leave `bench sensors` running unbounded over SSH. A second connection to the ADAM
can make it answer `unknown`.

## 7. Open sensor problems to raise at the same time

- **wb2 S1 (left end, ADAM input 2)** reads high with no truck. The controller already
  ignores it and reports it. Check the AX1-3 mounting, its wire and its logic setting.
- **wb2 S2 (middle, input 1)** flips between high and low. It may be real trucks, or a
  loose wire. Compare with the truck log before changing anything.
- **wb1** is not yet checked. The map in §3 is the reference site's and is unconfirmed.

## 8. Plan to share it

| Step | Who  | What                                                                                        |
| ---- | ---- | ------------------------------------------------------------------------------------------- |
| 1    | Us   | Send this page and the draft message below to the peer                                      |
| 2    | Peer | Fill in §5 and send photos of the ADAM terminals and each sensor                            |
| 3    | Us   | Compare with §3. Fix the config if the wiring differs, nothing else                         |
| 4    | Both | Run §6 together on a call, wb2 first                                                        |
| 5    | Us   | Record the answers in `02-hardware.md` and close the sensor items in `11-open-questions.md` |
| 6    | Both | Repeat for wb1                                                                              |

## 9. Draft message

> Hi, here is how the AX1-3 sensors reach our controller.
>
> Each AX1-3 goes to a digital input on the Advantech ADAM box: S1 left end to DI2, S2
> middle to DI1, S3 right end to DI0 (at wb2). Our controller reads the three inputs from
> the ADAM over Modbus TCP (172.19.22.22, port 502, function code 02) every 100 ms during a
> cycle. High means a truck is there, low means clear. If the ADAM does not answer we treat
> every sensor as unknown, not clear.
>
> We do not have the ADAM model number (you mentioned 7300, we don't have that on record)
> or how the AX1-3 is wired electrically. Could you send: the ADAM label, the AX1-3 output
> type and supply voltage, the terminal each sensor wire lands on, and the ADAM input mode
> (dry or wet contact)? Photos of the terminals are enough.
>
> Two sensors need a look: wb2 left end (S1) reads high with nothing there, and the middle
> (S2) flickers. Page attached with the check steps.
