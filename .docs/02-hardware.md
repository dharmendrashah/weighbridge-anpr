# 02 — Hardware

Channel numbers, IPs and wiring below come from the Python project's
`config-example.json` and `.plan/` notes. Everything marked **ASSUMED**
must be confirmed at the site before go-live
([11-open-questions.md](11-open-questions.md)).

## 1. Physical layout

```
 LEFT side                                                RIGHT side
 ┌─────────┐                                              ┌─────────┐
 │ Speaker │                                              │ Speaker │
 │   LED   │      ┌──────────────────────────────┐        │   LED   │
 │ Barrier │ ───► │  S1        S2 (middle)   S3  │ ◄───   │ Barrier │
 └─────────┘      │       weighbridge platform   │        └─────────┘
                  └──────────────────────────────┘
```

- One platform, one vehicle at a time.
- Each side has: 1 boom barrier, 1 LED sign, 1 speaker.
- Sensors sit on the platform. S2 is the "stop here" sensor in the middle.
  S1 and S3 are at the two ends.
- Diagram: draw.io page 1.

## 2. Direction mapping

`side` in the ANPR request is the side the vehicle **arrives from**.

| Vehicle arrives from | Entry barrier | LED shown on | Speaker used | Exit barrier |
| -------------------- | ------------- | ------------ | ------------ | ------------ |
| `LEFT`               | LEFT          | LEFT         | LEFT         | RIGHT        |
| `RIGHT`              | RIGHT         | RIGHT        | RIGHT        | LEFT         |

This is one pure function, `opposite(side)`. Nothing else in the code needs
to know about direction.

The Python project swapped sensor 1 and sensor 3 depending on direction. We do
**not**. We use S2 for "positioned" and "any sensor high" for occupancy, and
both are direction-independent. See
[12-reference-learnings.md](12-reference-learnings.md).

## 3. ADAM I/O module (Modbus TCP)

One ADAM module serves the barriers and the sensors. One TCP connection from
the controller, shared by every read and write, serialised by a mutex.

| Signal                   | Type                | Default address   | Status      |
| ------------------------ | ------------------- | ----------------- | ----------- |
| Barrier LEFT open pulse  | Coil (DO)           | 16                | **ASSUMED** |
| Barrier RIGHT open pulse | Coil (DO)           | 17                | **ASSUMED** |
| Sensor S1                | Discrete input (DI) | 2                 | **ASSUMED** |
| Sensor S2 (middle)       | Discrete input (DI) | 1                 | **ASSUMED** |
| Sensor S3                | Discrete input (DI) | 0                 | **ASSUMED** |
| Host / port              | —                   | `172.19.22.7:502` | **ASSUMED** |

Wire-level facts (so two implementers build the same thing):

- Addresses in `config.json` are Modbus **protocol addresses (0-based)**, which
  is what `modbus-serial` expects and what the Python project used. ADAM
  manuals list the same points 1-based with a prefix (DI0 = `00001`, DO0 =
  `00017`), so coil `16` is DO0 and discrete input `0` is DI0.
- Sensors: function code **02** (read discrete inputs). All configured sensors
  are fetched with **one** request over the range `min(address)..max(address)`,
  so S1, S2 and S3 come from a single atomic snapshot. At most 3 inputs, so the
  range is tiny.
- Barrier: function code **05** (write single coil), ON then OFF.
- One TCP connection, shared. A mutex serialises **requests**, not pulses: it
  is held for one request and **never** across the pulse sleep, so sensor
  polling continues during a pulse.

Behaviour rules for the adapter:

1. Connect lazily and reconnect on failure. Boot must succeed with ADAM
   offline.
2. **Any timeout or socket error destroys the socket.** The next request opens
   a fresh connection. `modbus-serial` does not do this on its own, and a
   pulled cable leaves a half-open socket. Enable TCP keepalive (10 s).
3. Barrier writes retry up to `adam.retryAttempts` total attempts with
   `adam.retryBackoffMs` linear backoff. **Sensor reads are one attempt, no
   retry**, so a poll can never block for seconds.
4. **Sensor reads never invent a value.** A failed read returns `unknown`,
   not `false`. The Python code returned `false` ("clear") on failure, which
   fails _open_. We fail closed: `unknown` is never treated as clear.
5. **Relay guard.** The adapter keeps `pendingOff` (both coils at boot). See
   [03 §5](03-cycle-flow.md). `isSafe()` is `pendingOff.isEmpty()`.
   `shutdown()` writes OFF to every coil with the shortest timeout.
6. **Idle monitor.** When no cycle runs, one sensor read every
   `sensors.idlePollIntervalMs` logs transitions only: `adam_offline` /
   `adam_online`, `platform_occupied` / `platform_clear` / `sensors_unknown`.
   It never changes behaviour. This is how an operator notices an ADAM that
   has been offline for hours.
7. **Device probe.** When no cycle runs, every 30 s (the first after 5 s) the
   kiosk and both LED signs get a TCP connect that closes at once, nothing is
   written. The result feeds the TUI DEVICES pane (`✓` / `✗` with its age), so the
   kiosk and signs show a state before the first vehicle. It is skipped during a
   cycle. Audio has no probe (a check would play sound), so it stays `–` until the
   first play. The latest result of a probe or a real write is what the pane shows.

### Barrier relays

**Confirmed by the product owner:** the controller can only **open** a barrier.
It cannot close one. The barrier closes by itself (the site's own barrier
logic, for example ground loop or IR beam). The Python code removed its own
close calls for the same reason.

- The controller exposes only `open(side)`. It pulses the relay for
  `barrier.pulseMs` (default 2000 ms) and releases it.
- There is no close channel, no close method, and no arm-position input in
  this design.
- A pulse always means "open". It is not a toggle, so no feedback is needed.
- **Commissioning must record** what a pulse does to an arm that is already up,
  one that is closing, and one held by the IR beam, and the minimum
  `barrier.pulseMs` that works (try 500, 1000, 2000). No code change is
  expected. A different result is an open question, not a silent workaround.
- **Power-loss safety (accepted residual risk).** ADAM holds its outputs when
  the PC dies. The site confirmed the module **cannot** fall back to OFF on its
  own (no usable watchdog or pulse mode), so a crash or power cut during the
  pulse leaves the coil ON until the next boot. Mitigations, all in software or
  site practice:
  - the pulse is short (`barrier.pulseMs`, set to the minimum that works at
    commissioning), so the exposure window is about 1–2 s per barrier opening;
  - OFF is always sent after ON, at shutdown, on `uncaughtException`, and for
    both coils at boot ([03 §5](03-cycle-flow.md));
  - Docker restarts the container (`restart: unless-stopped`);
  - a UPS on the controller host and the ADAM is recommended, so a power cut
    does not hit mid-pulse.
    The worst outcome is a barrier held open until the controller is back. It is
    a security problem, not a safety one.

### Position sensors

| Role       | Sensor | Used for                                     |
| ---------- | ------ | -------------------------------------------- |
| **Middle** | S2     | "Positioned" (stable high), plus occupancy   |
| **Ends**   | S1, S3 | Occupancy only (admission gate, clear check) |

`sensors.ends` is a required list. If an end sensor is damaged (S3 was at the
reference site), remove it from the list. It is then ignored everywhere,
and no code change is needed. `[]` means "S2 only". This replaces the Python
project's separate "sensor 2 only" mode.

**Stuck end sensor (0.4.7).** With `sensors.faultAfterS` set (for example `900`), an
end sensor that stays high for that long with no running cycle is ignored until it
reads low again (`sensor_quarantined`, `sensor_restored`). The config list is not
edited. The middle sensor is never ignored. Keep the booms off while one is ignored:
a real truck on that end can no longer be seen.

S2 alone does not prove a long truck is fully on the platform
([07 §6](07-failure-modes.md)).

## 4. LED signs (telnet text, `!row1@row2`)

| Side  | Default IP                             | Status                                    |
| ----- | -------------------------------------- | ----------------------------------------- |
| LEFT  | from `led.left.host` in `config.json`  | Set per site, like the ANPR `config.json` |
| RIGHT | from `led.right.host` in `config.json` | Same                                      |

No IP is hard-coded in the code. Each side carries its own `host` and `port`.
The values in `config.example.json` are placeholders (port `80` is what the
reference's `simple_text` example uses, **ASSUMED** to be the telnet port of
the sign: confirm at commissioning).

Protocol, copied from `_send_simple_text_telnet` in `hardware/led_display.py`
in the reference (`protocol: "simple_text"`). **This is the only protocol that
works on these signs.** The Huidu HTTP login and form, and the vendor binary
packet, are not used and not carried over.

1. Open a TCP connection to `<host>:<port>` and speak telnet. The sign
   negotiates options on connect. The adapter refuses every option the sign
   asks for (`DO x` is answered `WONT x`, `WILL x` is answered `DONT x`) and
   writes once the line has been quiet for 300 ms (at most 1 s after
   connecting). The reference gets the same pause from `telnetlib3`, which
   waits for negotiation to settle before returning.
2. Write the ASCII bytes `!<row1>@<row2>`, no terminator.
3. Close the connection (half-close, then drop it after 300 ms if the sign has
   not hung up). One connection per write.

- `show(side, number)` writes `!<number>@` (row 2 empty).
  `clear(side)` writes `!@`. **`!@` as "blank" is an assumption**: the
  reference never clears the sign (it refuses to send two empty rows).
  Verify with `bench led <side> --clear` on site ([11](11-open-questions.md)).
- Text is trimmed, cut to **20 characters** (the sign is 20 wide; 0.5.0, was 30), non-printable and non-ASCII
  characters become `?`, and `!` and `@` become spaces so a row can never
  break the format.
- The sign sends no acknowledgement. A write is **successful** when the text
  was written and flushed. A refused connection, a socket error or the
  timeout (`led.timeoutMs`, covering connect, negotiation and write) is a
  failed write (warn, best effort).
- Writes to one sign are serialised by a per-sign mutex, so two connections
  to the same sign never overlap.
- Transport: `node:net`. No dependency, no `fetch`.

## 5. Speakers (the host's default audio output)

- The controller plays on the **default audio output** of the host. No device
  names are configured and nothing is discovered. Left and right play on the
  same output.
- One prompt in v1: **"aage badho"** (`aage-badho.mp3` exists in the reference
  at `hardware/OMAN/Audio_Files/`).
- Playback: spawn `aplay -q <clip.wav>` with **no `-D`**, so ALSA uses its
  `default` device. The clip is a WAV committed under `assets/audio/`. That
  keeps the image free of audio decoders and needs only `alsa-utils`.
- `aplay` exits non-zero when the device or the clip cannot be opened. That is
  `failed`, logged as `audio_failed` with the ALSA message.
- Volume: `aplay` plays the samples unscaled. The card's own hardware volume is
  a host setting (`alsamixer`, then `alsactl store`). It is not in `config.json`.
- There is one output, so playback is serialised across both sides (a play
  request while a clip plays waits for it, at most one queued).
- A stuck `aplay` gets `SIGTERM` after `audio.playTimeoutMs`, then `SIGKILL` 1 s
  later. The clip must be shorter than `audio.playTimeoutMs`. The container runs
  with `init: true` so zombies are reaped.
- Which card is the default is a host matter (`/dev/snd` card 0, or an
  `asound.conf`). It is not in `config.json`.

## 6. Kiosk (HTTP)

| Direction          | Call                                                                                                       | Notes                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Controller → kiosk | `POST <kiosk.url>` body `{"vehicleNo": "<number>", "cycleId": "<uuid>"}`, `Content-Type: application/json` | HTTP 200 = ACK. Reference default `http://172.19.22.25:5555/` (**ASSUMED**). |
| Kiosk → controller | `POST /vehicle-pass`                                                                                       | Payload and rules in [05](05-api-contracts.md).                              |

## 7. Best-effort vs critical devices

| Device             | Class        | If it fails                                                                                   |
| ------------------ | ------------ | --------------------------------------------------------------------------------------------- |
| ADAM sensors       | **Critical** | Cycle cannot start. During a cycle it counts as "not positioned" / "not clear" until timeout. |
| ADAM barrier relay | **Critical** | Abort the cycle. Whatever the ON result, force OFF until it is acknowledged (relay guard).    |
| Kiosk              | **Critical** | Abort the cycle after retries.                                                                |
| LED                | Best effort  | Log a warning. The cycle continues.                                                           |
| Speaker            | Best effort  | Log a warning. The cycle continues.                                                           |
