# 06 — Configuration

One JSON file, `config.json`, in the same spirit as the ANPR project's
`config.json`.

- **Everything lives in this file.** The service reads **no environment
  variables**. Not the path, not the LED addresses, not the token. There is no
  command-line flag that changes behaviour either (the bench tool's optional
  `--config <path>` is the only exception, and it is not the service).
- **One `config.json` per deployment, and one deployment per weighbridge.**
  Two weighbridges means two containers with two files. The service itself
  knows nothing about other weighbridges.
- The file is always read from the fixed path `/app/config/config.json`
  inside the container. Docker mounts the site's **directory** there (see
  [08](08-docker-deployment.md)).
- Parsed and validated once at boot by a zod schema in
  `src/infrastructure/config/`. A bad or missing value stops the process with
  one clear message naming the key.
- No hot reload. Edit the file and restart the container.
- `config.json` is **not** committed. `config.example.json` is, with
  placeholder values.
- Defaults marked **ASSUMED** come from the Python project and need site
  confirmation ([11](11-open-questions.md)).
- Every LED, ADAM, audio and kiosk address comes from this file. Nothing is
  hard-coded.
- `main.ts` maps the validated config onto small types the application layer
  owns (`CycleConfig`, and so on). The application never imports the config
  module ([04 §2](04-architecture.md)).

## 1. Example shape

```json
{
  "weighbridgeId": "WB-01",
  "logLevel": "info",
  "http": { "host": "0.0.0.0", "port": 8000, "vehiclePassAllowFrom": ["172.19.22.25"] },
  "auth": { "anprToken": "change-me" },
  "adam": {
    "host": "172.19.22.7",
    "port": 502,
    "unitId": 1,
    "timeoutMs": 2000,
    "retryAttempts": 3,
    "retryBackoffMs": 200
  },
  "barrier": { "leftCoil": 16, "rightCoil": 17, "pulseMs": 2000 },
  "sensors": { "middle": 1, "ends": [2, 0], "pollIntervalMs": 100, "idlePollIntervalMs": 5000 },
  "led": {
    "enabled": true,
    "timeoutMs": 3000,
    "left": { "host": "172.19.22.10", "port": 80, "username": "admin", "password": "admin" },
    "right": { "host": "172.19.22.9", "port": 80, "username": "admin", "password": "admin" }
  },
  "audio": {
    "enabled": true,
    "playTimeoutMs": 10000,
    "clips": { "moveForward": "assets/audio/move-forward.wav" }
  },
  "kiosk": {
    "url": "http://172.19.22.25:5555/",
    "timeoutMs": 5000,
    "retryAttempts": 3,
    "retryBackoffMs": 1000
  },
  "cycle": {
    "positionStableMs": 5000,
    "positionTimeoutS": 180,
    "weighmentTimeoutS": 300,
    "clearStableMs": 3000,
    "clearTimeoutS": 120,
    "admissionClearMs": 1000,
    "cooldownAfterReleaseS": 10,
    "recentVehicleWindowS": 300,
    "lateCallbackWindowS": 900,
    "placeholderNumbers": ["0"]
  }
}
```

The example values are placeholders copied from the Python project. Each
site sets its own.

## 2. Keys

"Required" means the key must be present. A missing required key stops boot.

### Top level, HTTP and security

| Key                         | Default      | Notes                                                                                                                                                                                                            |
| --------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `weighbridgeId`             | **required** | Short name of this weighbridge. Added to every log line.                                                                                                                                                         |
| `logLevel`                  | `info`       | `debug` shows admission rejections on every retry.                                                                                                                                                               |
| `http.host`                 | `0.0.0.0`    | Bind inside the container. Limit exposure with compose and the firewall.                                                                                                                                         |
| `http.port`                 | `8000`       | The compose port mapping must use the same number ([08](08-docker-deployment.md)).                                                                                                                               |
| `http.vehiclePassAllowFrom` | **required** | Source IPs allowed to call `/vehicle-pass` (just the kiosk). This is the **only** protection on that route, because the kiosk sends no token. An empty array `[]` disables the check and logs a warning at boot. |
| `auth.anprToken`            | **required** | Bearer token for `POST /api/v1/vehicles`. Never logged.                                                                                                                                                          |

### ADAM (Modbus TCP)

| Key                          | Default      | Notes                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adam.host`                  | **required** | `172.19.22.7` at the reference site, **ASSUMED**.                                                                                                                                                                                                                                                                                                                                                              |
| `adam.port`                  | `502`        |                                                                                                                                                                                                                                                                                                                                                                                                                |
| `adam.unitId`                | `1`          |                                                                                                                                                                                                                                                                                                                                                                                                                |
| `adam.timeoutMs`             | `2000`       | Per request. A timeout destroys the socket ([02 §3](02-hardware.md)).                                                                                                                                                                                                                                                                                                                                          |
| `adam.retryAttempts`         | `3`          | **Total attempts**, not "retries after the first". Applies to barrier writes only. Sensor reads are always one attempt.                                                                                                                                                                                                                                                                                        |
| `adam.retryBackoffMs`        | `200`        | Linear, between attempts. Also the interval of the relay guard.                                                                                                                                                                                                                                                                                                                                                |
| `barrier.leftCoil`           | **required** | Modbus **protocol** (0-based) address. `16` at the reference site, **ASSUMED**. Open pulse only.                                                                                                                                                                                                                                                                                                               |
| `barrier.rightCoil`          | **required** | Same. `17` at the reference site, **ASSUMED**.                                                                                                                                                                                                                                                                                                                                                                 |
| `barrier.pulseMs`            | `2000`       | Coil ON duration. Record the minimum that works at commissioning.                                                                                                                                                                                                                                                                                                                                              |
| `sensors.middle`             | **required** | S2 discrete input (0-based). `1` at the reference site, **ASSUMED**.                                                                                                                                                                                                                                                                                                                                           |
| `sensors.ends`               | **required** | List of end-sensor discrete inputs (S1, S3). Remove a damaged one here. An explicit `[]` is allowed and means "S2 only". There is **no default**, so a forgotten key cannot silently remove the safety sensors.                                                                                                                                                                                                |
| `sensors.pollIntervalMs`     | `100`        | Sensor polling during a cycle and admission.                                                                                                                                                                                                                                                                                                                                                                   |
| `sensors.faultAfterS`        | `0`          | `0` (off) or at least `60`. An **end** sensor that reads high for this long with **no truck on the platform** (no running cycle) is ignored (read as low) and logged as `sensor_quarantined`. It is trusted again after 3 low idle reads (`sensor_restored`). The middle sensor is never ignored. While a sensor is ignored a truck standing there is not seen: keep the booms **off**. A good value is `900`. |
| `sensors.idlePollIntervalMs` | `5000`       | Read when no cycle runs, only to log state transitions (`adam_offline`, `platform_occupied`, ...). Never changes behaviour.                                                                                                                                                                                                                                                                                    |

### LED (telnet)

| Key                               | Default                 | Notes                                                                                      |
| --------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------ |
| `led.enabled`                     | `true`                  | `false` turns the adapter into a no-op. The `left` and `right` blocks may then be omitted. |
| `led.timeoutMs`                   | `3000`                  | Per write: connect, telnet negotiation and send.                                           |
| `led.left.host`, `led.right.host` | **required if enabled** | Per site.                                                                                  |
| `led.<side>.port`                 | `80`                    | The sign's telnet port. `80` is what the reference config uses, **ASSUMED**.               |

### Audio

| Key                                                                           | Default                         | Notes                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audio.enabled`                                                               | `true`                          | `false` turns the adapter into a no-op. The `left` and `right` blocks may then be omitted.                                                                                                                                                                                                                                                                          |
| `audio.playTimeoutMs`                                                         | `10000`                         | A stuck `aplay` gets SIGTERM after this, SIGKILL 1 s later. Keep it above the clip length.                                                                                                                                                                                                                                                                          |
| `audio.device`                                                                | unset                           | An ALSA device passed to `aplay -D`, e.g. `plughw:CARD=Audio,DEV=0` (the USB card; `aplay -L` lists names). Unset uses ALSA's default, which inside the container is card 0 (HDMI). Add it after the image is deployed.                                                                                                                                             |
| `audio.clips.moveForward`                                                     | `assets/audio/move-forward.wav` | Legacy GO clip while `queue.enabled` is false, and the test clip (`bench audio`, TUI `P`). Path relative to `/app`.                                                                                                                                                                                                                                                 |
| `audio.clips.goLeft`, `goRight`, `kiosk`, `exitLeft`, `exitRight`, `operator` | none                            | Ordered-waiting clips (15 R3). Optional: a missing key means that clip is silent (warning `audio_clips_missing` at boot). Each file must exist when set. Candidates are in `assets/audio/` (`go-left.wav`, `go-right.wav`, `kiosk.wav`, `exit-left.wav`, `exit-right.wav`, `operator.wav`); listen on site first. `exitLeft` means the truck exits toward the left. |

### Kiosk

| Key                    | Default      | Notes                                                           |
| ---------------------- | ------------ | --------------------------------------------------------------- |
| `kiosk.url`            | **required** | `http://172.19.22.25:5555/` at the reference site, **ASSUMED**. |
| `kiosk.timeoutMs`      | `5000`       | Per attempt.                                                    |
| `kiosk.retryAttempts`  | `3`          | **Total attempts.**                                             |
| `kiosk.retryBackoffMs` | `1000`       | Linear.                                                         |

### Watchman (0.4.8, all optional)

| Key                         | Default                                                  | Notes                                                                                                                                            |
| --------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `watchman.enabled`          | `true`                                                   | Turns the problem checks and messages on or off. Never changes a cycle.                                                                          |
| `watchman.intervalS`        | `30`                                                     | How often it looks (at least 5).                                                                                                                 |
| `watchman.deviceDownAfterS` | `60`                                                     | A sign, speaker, kiosk, boom or the gate box must fail this long before it is reported (at least 10).                                            |
| `watchman.clearAfterS`      | `30`                                                     | A problem is cleared once it has been fine this long.                                                                                            |
| `watchman.sensorStuckS`     | `900`                                                    | An eye high with no truck this long is reported (at least 60).                                                                                   |
| `watchman.refusedAfterS`    | `600`                                                    | Trucks turned away with `pad_occupied` this long, still going on, is reported (at least 60).                                                     |
| `watchman.noVehicleAfterS`  | `10800`                                                  | No ANPR request and no truck on the middle eye for this long. `0` is off, otherwise at least `600`.                                              |
| `watchman.reminderEveryS`   | `1800`                                                   | An open problem is repeated this often (at least 60).                                                                                            |
| `watchman.quietHours`       | `{"from":"00:00","to":"06:00","timeZone":"Asia/Muscat"}` | `no_vehicle` only. `null` for none. `from` and `to` are `HH:MM`, may cross midnight, and must differ.                                            |
| `watchman.whatsapp`         | `null`                                                   | `{ "gatewayUrl", "contentSid", "phoneNumbers": ["+91..."], "timeoutMs": 10000 }`. Posts each message to the gateway. Secret: keep it out of git. |

### Event file (`ledger`)

Off unless enabled. Writes selected log events to a JSON-lines file for the checker of [18](18-weighment-reconciliation.md). Never changes a cycle.

| Key               | Default            | Notes                                                                                        |
| ----------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| `ledger.enabled`  | `false`            | Deploy the image first, then add the key.                                                    |
| `ledger.path`     | `/app/data/ledger` | Absolute path inside the container. The `data` volume is mounted at `/app/data`.             |
| `ledger.maxBytes` | `67108864`         | The file is renamed and a new one started at this size, and at midnight UTC (at least 1024). |

`ledger.timeZone` (default `Asia/Muscat`) is the zone of the site day for `wb-controller report`. The site day runs from 06:00 to 06:00 the next morning, and is named by the date it started.

**`ledger.report`** (off unless set; needs `ledger.enabled: true`) emails the day that just ended, each
morning, with a CSV of every truck attached. It holds a mail account, so it lives only in
`config.json`, never in git. An old image rejects the unknown key, so deploy the image first, then add it.

```json
"ledger": {
  "enabled": true,
  "report": {
    "at": "07:00",
    "to": ["someone@example.com"],
    "from": "sender@example.com",
    "smtp": { "host": "smtp.example.com", "port": 465, "secure": true, "user": "sender@example.com", "password": "app-password" }
  }
}
```

`at` is on the `ledger.timeZone` clock (default `07:00`). `smtp.timeoutMs` defaults to `20000`.
The day sent is written to `report-sent` in the ledger folder only once the mail is accepted, so a
restart does not repeat it and a missed morning is made up when the service is next up. A failed
send is tried again every 10 minutes and logs `report_email_failed`.

**`ledger.backendProbe`** (off unless set; needs `ledger.enabled: true`) checks every `intervalS` seconds (default 60, at least 10) that the backend answers a request to `url` (`http` or `https`), within `timeoutMs` (default 5000). It writes `backend_unreachable` and `backend_reachable` to the event file and the daily report names those hours, see [18](18-weighment-reconciliation.md) §7.12. Any answer counts, an error status too. It sends no data.

```json
"ledger": { "enabled": true, "backendProbe": { "url": "https://backendtms.jindalsteel.om/" } }
```

**`ledger.page`** (off unless set; needs `ledger.enabled: true`) serves a read-only page on **port 8090**:
`http://<host>:8090/`. With `token` set (at least 16 characters) the browser asks for it as the password and ignores the
user name. With no `token` (`"page": {}`) there is no login: anyone who can reach the port sees it,
so rely on NetBird and the site network to limit who that is. Rollout order is the same: image first, then the key.

```json
"ledger": { "enabled": true, "page": {} }
```

It shows one site day: trucks weighed, how many scans differ (count and percentage), a row per
truck with both codes, and the kiosk weighings that had no cycle. `?day=YYYY-MM-DD` picks the day,
`?only=different` keeps the differences, `?only=missed` keeps the trucks ANPR did not detect, and
`/picture?day=…` shows the day as the picture the daily email has, and `/report.csv?day=…` downloads the CSV. It only reads. Kiosk weighings with no cycle are rows too:
MISSED (ANPR sent no plate), NOT_ADMITTED (ANPR sent it and no cycle started), see
[18](18-weighment-reconciliation.md) §7.10.
The port is fixed and `deploy/docker-compose.yml` publishes it. It is plain HTTP, so keep it on the
site network and NetBird; a token is only a guard against a stray visitor.

### Cycle cameras (`cameras`)

Built in stages ([19](19-cycle-cameras.md)). Since 0.18.0 the controller accepts a `cameras` key and ignores what is in it: the camera service reads and checks it, so a wrong value there cannot stop the controller. The boot log masks the whole key. It needs `ledger.enabled`. Rollout: image first, then the key. Rollback: remove the key, then revert the image.

### Cycle timings

Timer start and end points are defined in [03 §3](03-cycle-flow.md).

| Key                           | Default | Notes                                                                                                                                              |
| ----------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cycle.positionStableMs`      | `5000`  | S2 must stay high this long. Also the pre-weigh settle.                                                                                            |
| `cycle.positionTimeoutS`      | `180`   | From the entry barrier pulse done to positioned.                                                                                                   |
| `cycle.weighmentTimeoutS`     | `300`   | From the first kiosk push attempt to `/vehicle-pass`.                                                                                              |
| `cycle.clearStableMs`         | `3000`  | All enabled sensors low this long. Also the "vehicle left" window.                                                                                 |
| `cycle.clearTimeoutS`         | `120`   | From the exit barrier pulse done to platform clear. Timeout logs an error and releases.                                                            |
| `cycle.admissionClearMs`      | `1000`  | Admission needs all sensors low for this long.                                                                                                     |
| `cycle.cooldownAfterReleaseS` | `10`    | Admission pause after a cycle release. `0` disables.                                                                                               |
| `cycle.recentVehicleWindowS`  | `300`   | Same number refused for this long after a **completed** cycle. `0` disables.                                                                       |
| `cycle.lateCallbackWindowS`   | `900`   | A late `vehicle pass` is honoured this long after `kiosk_unreachable`, `weighment_failed` or `weighment_timeout`. `0` disables.                    |
| `cycle.placeholderNumbers`    | `["0"]` | Normalised numbers that stand for "unknown plate". They skip the recent window and never get the idempotent `202`. Entries are normalised at load. |

### Ordered waiting (R2, 0.6.0)

All keys have in-code defaults. **The schema is strict: an old image crash-loops on a new
key, so deploy the image first, then add keys. To roll back, remove the keys first.**
With `queue.enabled: false` (the default) nothing below is used and the old
one-truck-at-a-time answers stay. Side mapping is fixed: `sensors.ends[0]` is the LEFT
entry (S1), `sensors.ends[1]` the RIGHT entry (S3).

| Key                    | Default | Meaning                                                                                                                     |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `queue.enabled`        | `false` | Ordered waiting, the handover gate and the new lifecycle. Needs `sensors.ends` of exactly two entries.                      |
| `queue.ttlS`           | `10`    | A waiting plate that stops retrying drops out after this long. At least 6 (three missed 2 s retries).                       |
| `queue.max`            | `20`    | Plates held. The next gets `503 queue_full`. At least 1.                                                                    |
| `queue.skipBlockS`     | `60`    | An operator-skipped plate is refused this long, or the camera would put it straight back. `0` disables.                     |
| `queue.stallS`         | `300`   | A non-empty line with no `202` and no finished cycle for this long shows "line is stuck". At least 60.                      |
| `cycle.handoverS`      | `15`    | After a pass the next truck waits this long (replaces `cooldownAfterReleaseS` and the recent window). Below `handoverMaxS`. |
| `cycle.handoverMaxS`   | `120`   | A truck that has not left the middle sensor after this long raises `bridge_not_clearing`.                                   |
| `cycle.sideChangeGapS` | `10`    | A truck from the other side also waits for its entry end to read low and the middle to stay low this long.                  |
| `cycle.attentionS`     | `60`    | Reserved for the spoken operator alert (R3).                                                                                |
| `cycle.weightCheckS`   | `30`    | Beyond `handoverS` plus this, a truck still on the bridge raises "check the weight".                                        |

## 3. Validation rules (checked at boot)

- Unknown keys are rejected, so typos fail loudly.
- `cycle.handoverS` is below `cycle.handoverMaxS`. `queue.enabled` needs `sensors.ends` of exactly two entries.
- Every key marked **required** is present.
- `sensors.middle` must not appear in `sensors.ends`, and `sensors.ends` has
  no duplicates.
- All coil and discrete-input addresses are integers `0–65535`. Left and right
  coils differ.
- `barrier.pulseMs` is `100–10000`.
- `adam.retryAttempts` and `kiosk.retryAttempts` are integers `1–10`.
- Every `*Ms` and `*S` value is a positive integer, **except**
  `cycle.cooldownAfterReleaseS`, `cycle.recentVehicleWindowS` and
  `cycle.lateCallbackWindowS`, where `0` is allowed and disables the feature.
- `cycle.positionStableMs`, `cycle.clearStableMs` and `cycle.admissionClearMs`
  are each at least `3 × sensors.pollIntervalMs`.
- `cycle.positionStableMs < cycle.positionTimeoutS × 1000` and
  `cycle.clearStableMs < cycle.clearTimeoutS × 1000`.
- `http.vehiclePassAllowFrom` entries are valid IPv4 or IPv6 addresses.
- `kiosk.url` is an absolute `http` or `https` URL.
- If `audio.enabled` is true, `audio.clips.moveForward` and every other clip that is set
  exist on disk. `audio.device` is one optional ALSA name for both sides (there is one output). If `led.enabled` is true, both LED hosts and passwords are set.

The TUI adds **no** config keys. Its socket path (`/run/wb/admin.sock`) is a
constant in code ([13](13-operator-tui.md)).

Boot never needs the hardware to be reachable. It logs the effective config
with secrets masked (`auth.anprToken`, `led.*.password`), then starts serving.
