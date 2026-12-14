# 08 — Docker and Deployment

One image, one container, one weighbridge. Target host: Linux with the USB
sound cards attached (D3).

## 1. Image

Multi-stage build.

| Stage | Base | Does |
|-------|------|------|
| `build` | Node LTS, slim (Debian) | `npm ci`, `tsc`, produces `dist/` (including `dist/main.js`, `dist/healthcheck.js`, `dist/bench.js`) |
| `runtime` | Node LTS, slim (Debian) | `npm ci --omit=dev`, copies `dist/` and `assets/`, installs `alsa-utils` only |

Notes:

- Debian slim, not Alpine: `aplay` and ALSA behave predictably on glibc. Image
  size is not a concern for one site.
- The only OS package is `alsa-utils`. Audio is committed as WAV, so no
  decoder is needed.
- `WORKDIR /app`. Relative paths such as `assets/audio/move-forward.wav` resolve
  against it.
- A non-root user `wb` (fixed uid `1000`) with a **supplementary** `audio`
  group, added at run time with `group_add` (the host's gid differs between
  machines, so it is not baked into the image).
- Entry point `node dist/main.js`. No environment variables are set or read;
  behaviour comes only from `/app/config/config.json`.
- No build tools, no TypeScript, no dev dependencies in the runtime stage.
- `dist/tui.js` (the operator TUI, [13](13-operator-tui.md)) ships in the image
  too. The Dockerfile creates `/run/wb`, owned by `wb`, for the admin socket.
  The root filesystem stays writable for it (no `read_only`), or `/run/wb` is a
  `tmpfs` if the site hardens it.
- `dist/bench.js` ships in the image so commissioning runs against the real
  devices inside the same container ([09 §6](09-testing-strategy.md)).

## 2. Compose file (shape)

```yaml
services:
  wb-controller:
    image: wb-hardware-controller:<version>
    restart: unless-stopped
    init: true                # reaps aplay zombies, forwards signals
    volumes:
      - ./config:/app/config:ro      # a DIRECTORY holding config.json (see below)
      - /dev/snd:/dev/snd            # USB sound cards (live view of the host dir)
    device_cgroup_rules:
      - "c 116:* rwm"                # ALSA char devices, major 116 (verify with ls -l /dev/snd)
    ports:
      - "8080:8080"           # both numbers = http.port in config.json. Restrict at the firewall to ANPR + kiosk hosts
    group_add:
      - "29"                  # host's `audio` group id, edit per host (quoted number)
    stop_grace_period: 15s
    healthcheck:
      test: ["CMD", "node", "dist/healthcheck.js"]
      interval: 15s
      timeout: 3s
      retries: 3
    logging:
      driver: json-file
      options: { max-size: "20m", max-file: "5" }
```

Why these choices:

- **Mount the directory, not the file.** A single-file bind mount pins the
  file's inode. An editor that saves by replacing the file leaves the running
  container looking at the old, deleted file. A directory mount always shows
  the current file.
- **`/dev/snd` as a volume plus `device_cgroup_rules`, not `devices:`.** With
  `devices:` the container fails to *create* if the sound cards are not yet
  enumerated at host boot, and `restart: unless-stopped` does not recover from
  a create error. The volume form starts regardless, and a replugged card shows
  up inside the container because it is the same host directory. A card that
  was unplugged during a play fails that play (warn, best effort).
- **`http.port` coupling.** The compose `ports` mapping and the healthcheck both
  depend on `http.port`. The default is `8080`. If a site changes it, change
  the mapping to match. `dist/healthcheck.js` reads `http.port` from the config
  itself, always connects to `127.0.0.1`, has a 2 s timeout, and exits non-zero
  on any failure or non-200.

Network: default bridge networking is enough, because ADAM, LED signs and the
kiosk are plain outbound TCP/HTTP on the site LAN. Docker's published ports
preserve the source IP on Linux, which `http.vehiclePassAllowFrom` relies on
([06](06-configuration.md)). Verify it at commissioning (§4). Use
`network_mode: host` only if the site LAN is not reachable from the bridge
network, and then drop the `ports` section.

## 3. Audio on the host

1. Plug in both USB sound cards.
2. `aplay -l` on the host lists them. Pick names such as
   `plughw:CARD=Device,DEV=0` and `plughw:CARD=Device_1,DEV=0`.
3. **Pin the two cards** so left and right cannot swap on reboot. With two
   identical cards the names `Device` and `Device_1` come from enumeration
   order. Use a udev rule keyed on the USB port path (preferred) or
   `options snd_usb_audio index=1,2` plus distinct card ids on the host. After
   every host reboot at commissioning, run `bench audio left` and
   `bench audio right` and confirm the right speaker plays.
4. Put the names in `audio.left.device` and `audio.right.device` in `config.json`.
5. Find the `audio` group id with `getent group audio` and write it into `group_add` in the compose file. It is a number in the compose file, not a variable.
6. The host must not play sound through the same cards from another process.
   ALSA without dmix is exclusive.
7. Cards plugged in after boot are visible without a container restart (see §2).
   If a play fails after a replug, restart the container once.

Docker Desktop on macOS or Windows cannot pass `/dev/snd`. Development there
runs with `audio.enabled` set to `false`.

## 4. Network and security

- Open the HTTP port only to the ANPR host and the kiosk host. In addition,
  `http.vehiclePassAllowFrom` limits `/vehicle-pass` to the kiosk's IP. It is the
  only protection on that route, since the kiosk sends no token.
- Firewall rules for published Docker ports go in the `DOCKER-USER` chain,
  not in `INPUT`, or they are bypassed.
- **Commissioning check:** call `/vehicle-pass` from a third host and confirm
  `403`. Call it from the kiosk and confirm it is **not** `403` (source IP
  preserved).
- Outbound: ADAM `:502`, LED `:80`, kiosk `:1234` (**ASSUMED**).
- Keep `config.json` out of git (commit only `config.example.json`). It holds `auth.*` and the LED passwords, like the ANPR `config.json`.
- Mount the directory read-only at `/app/config`. Edit the file and restart the container to apply changes.
- One `config/` directory and one compose project per weighbridge.
- Change the LED default credentials on site.

## 5. Logging

- JSON lines on stdout. No log files inside the container.
- Docker's `json-file` driver rotates (see compose).
- Tail with `docker logs -f wb-controller`. Filter a cycle with
  `jq 'select(.cycleId=="...")'`.

## 6. Lifecycle

| Event | Behaviour |
|-------|-----------|
| `docker stop` | `SIGTERM`, graceful shutdown per [07 §4](07-failure-modes.md), 15 s grace, 12 s internal hard limit |
| Crash or host power cut | Docker restarts it. State is lost (D4). Boot forces both barrier coils OFF and blanks both LEDs ([03 §5](03-cycle-flow.md)) |
| Upgrade | Check `bench sensors` (read-only) shows an empty platform and no cycle is in the log, then stop, pull the new tag, start |
| Rollback | Run the previous tag. No migrations exist |

### Operator TUI

Run on the host: `docker compose exec -it wb-controller node dist/tui.js`.
The repo ships a one-line helper `wb-tui` that wraps it. The admin socket lives
inside the container and is never published. The TUI needs a terminal of at
least 100 × 30. Several can run at once. `--readonly` hides every action.

### Bench and the live service

Both open a Modbus TCP connection to the same ADAM, and ADAM modules limit
concurrent connections. Rules:

- `bench sensors`, `bench audio`, `bench led` are safe while the service runs.
  For live manual actions use the TUI instead of `bench barrier`.
- `bench barrier` and `bench kiosk` **refuse to run** while the service
  answers on the compose network, so stop it first
  (`docker compose stop wb-controller`). `bench barrier` asks for typed
  confirmation as well ([09 §6](09-testing-strategy.md)).

### 6.1 Versioning

Images are tagged with the git tag (`v0.1.0`). `latest` is not used in the
site compose file.

## 7. CI (minimal)

On each push: `npm ci`, lint, typecheck, unit and contract tests, build the
image. On a tag: push the image. No deployment automation in v1.
