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
|----------------------|---------------|--------------|--------------|--------------|
| `LEFT`  | LEFT  | LEFT  | LEFT  | RIGHT |
| `RIGHT` | RIGHT | RIGHT | RIGHT | LEFT  |

This is one pure function, `opposite(side)`. Nothing else in the code needs
to know about direction.

The Python project swapped sensor 1 and sensor 3 depending on direction. We do
**not**. We use S2 for "positioned" and "any sensor high" for occupancy, and
both are direction-independent. See
[12-reference-learnings.md](12-reference-learnings.md).

## 3. ADAM I/O module (Modbus TCP)

One ADAM module serves the barriers and the sensors. One TCP connection from
the controller, shared by every read and write, serialised by a mutex.

| Signal | Type | Default address | Status |
|--------|------|-----------------|--------|
| Barrier LEFT open pulse | Coil (DO) | 16 | **ASSUMED** |
| Barrier RIGHT open pulse | Coil (DO) | 17 | **ASSUMED** |
| Sensor S1 | Discrete input (DI) | 2 | **ASSUMED** |
| Sensor S2 (middle) | Discrete input (DI) | 1 | **ASSUMED** |
| Sensor S3 | Discrete input (DI) | 0 | **ASSUMED** |
| Host / port | — | `172.19.22.7:502` | **ASSUMED** |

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
   fails *open*. We fail closed: `unknown` is never treated as clear.
5. **Relay guard.** The adapter keeps `pendingOff` (both coils at boot). See
   [03 §5](03-cycle-flow.md). `isSafe()` is `pendingOff.isEmpty()`.
   `shutdown()` writes OFF to every coil with the shortest timeout.
6. **Idle monitor.** When no cycle runs, one sensor read every
   `sensors.idlePollIntervalMs` logs transitions only: `adam_offline` /
   `adam_online`, `platform_occupied` / `platform_clear` / `sensors_unknown`.
   It never changes behaviour. This is how an operator notices an ADAM that
   has been offline for hours.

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

| Role | Sensor | Used for |
|------|--------|----------|
| **Middle** | S2 | "Positioned" (stable high), plus occupancy |
| **Ends** | S1, S3 | Occupancy only (admission gate, clear check) |

`sensors.ends` is a required list. If an end sensor is damaged (S3 was at the
reference site), remove it from the list. It is then ignored everywhere,
and no code change is needed. `[]` means "S2 only". This replaces the Python
project's separate "sensor 2 only" mode.

S2 alone does not prove a long truck is fully on the platform
([07 §6](07-failure-modes.md)).

## 4. LED signs (Huidu HTTP, port 80)

| Side | Default IP | Status |
|------|------------|--------|
| LEFT | from `led.left.host` in `config.json` | Set per site, like the ANPR `config.json` |
| RIGHT | from `led.right.host` in `config.json` | Same |

No IP is hard-coded in the code. Each side carries its own `host`, `port`,
`username` and `password`, the same shape as `peripherals.led` in the ANPR
config. The values in `config.example.json` are placeholders.

Exact protocol, copied from `hardware/huidu_led.py` in the reference. Both
requests are `application/x-www-form-urlencoded`, UTF-8, `urlencode` of an
**ordered list of pairs** (order matters, the device parses positionally).

**1. Login.** `POST http://<host>:<port>/` with body:

```
SBM=0&user1=<username>&pass1=<password>
```

HTTP Basic auth is ignored by the sign. The reply is an HTML page containing a
short-lived token in a link, `token=` followed by digits, **possibly after a
literal newline**. Extract with the byte regex `token=\s*([0-9A-Za-z]+)`. No
token means failed login (bad credentials), log a warning and skip the write.

**2. Write.** `POST http://<host>:<port>/?p=s&token=<token>` with headers
`Referer: <that URL>` and `Origin: http://<host>:<port>`, body (this exact
order, `SBM=2` appears twice):

```
SBM=2&DT1=<row1>&DT2=1&DT3=2&DT4=1&SBM=2&DT5=<row2>&DT6=1&DT7=2&DT8=1
```

| Field | Meaning | Value |
|-------|---------|-------|
| `DT1` / `DT5` | text of row 1 / row 2 | the text, **truncated to 30 characters**, empty string blanks the row |
| `DT2` / `DT6` | hold interval (minutes) | `1` |
| `DT3` / `DT7` | font (`2` = Arial 14 in the sign's dropdown) | `2` |
| `DT4` / `DT8` | effect (`1` = still, `2` = scroll) | `1` |

- A write is **successful** if the HTTP status is 200. Anything else, a
  timeout or a socket error is a failed write (warn, best effort).
- The token expires within minutes. Do a **fresh login before every write**.
- `show(side, number)` writes row 1 = number, row 2 = empty.
  `clear(side)` writes both rows empty. **Both rows are always sent**, so stale
  text on row 2 is always overwritten.
- Writes to one sign are serialised by a per-sign mutex.
- The text is sent as given (UTF-8, URL-encoded), after trimming. A number
  already contains only what ANPR sent (maximum 30 characters by validation).
- Transport: use `node:http` with a non-pooling agent
  (`keepAlive: false`, `Connection: close`). The sign's embedded web server
  closes idle sockets and answers loosely, and pooled keep-alive in Node's
  built-in `fetch` can fail on reuse. Do **not** use `fetch` for the LED.

The old raw-TCP packet protocol (`!plate@weight`) never worked on these signs.
It is not carried over.

## 5. Speakers (ALSA on the Linux host)

- Each side has its own USB sound card (D3).
- One prompt in v1: **"aage badho"** (`aage-badho.mp3` exists in the reference
  at `hardware/OMAN/Audio_Files/`).
- Playback: spawn `aplay -q -D <device> <clip.wav>`. The clip is converted
  from MP3 to WAV once and committed under `assets/audio/`. That keeps the
  image free of audio decoders.
- ALSA without dmix is exclusive. Playback is serialised per device (a play
  request for a busy device waits for the current clip, at most one queued).
- A stuck `aplay` gets `SIGTERM` after `audio.playTimeoutMs`, then `SIGKILL` 1 s
  later. The container runs with `init: true` so zombies are reaped.
- Device names come from `audio.left.device` / `audio.right.device`
  (for example `plughw:CARD=Device,DEV=0`). Discovery uses `aplay -l` on the
  host, documented in [08](08-docker-deployment.md).
- Two identical USB cards enumerate in arbitrary order, so `Device` and
  `Device_1` can **swap on reboot**. Pinning them with udev or `snd_usb_audio`
  index options on the host is **mandatory** ([08 §3](08-docker-deployment.md)).

## 6. Kiosk (HTTP)

| Direction | Call | Notes |
|-----------|------|-------|
| Controller → kiosk | `POST <kiosk.url>` body `{"vehicleNo": "<number>"}`, `Content-Type: application/json` | HTTP 200 = ACK. Reference default `http://172.19.22.24:1234/` (**ASSUMED**). |
| Kiosk → controller | `POST /vehicle-pass` | Payload and rules in [05](05-api-contracts.md). |

## 7. Best-effort vs critical devices

| Device | Class | If it fails |
|--------|-------|-------------|
| ADAM sensors | **Critical** | Cycle cannot start. During a cycle it counts as "not positioned" / "not clear" until timeout. |
| ADAM barrier relay | **Critical** | Abort the cycle. Whatever the ON result, force OFF until it is acknowledged (relay guard). |
| Kiosk | **Critical** | Abort the cycle after retries. |
| LED | Best effort | Log a warning. The cycle continues. |
| Speaker | Best effort | Log a warning. The cycle continues. |
