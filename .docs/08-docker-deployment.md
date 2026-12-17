# 08 — Docker and Deployment

One image, one container, one weighbridge. Target host: Linux with a sound card
attached (D3).

## 1. Image

Multi-stage build.

| Stage     | Base                    | Does                                                                                                 |
| --------- | ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `build`   | Node LTS, slim (Debian) | `npm ci`, `tsc`, produces `dist/` (including `dist/main.js`, `dist/healthcheck.js`, `dist/bench.js`) |
| `runtime` | Node LTS, slim (Debian) | `npm ci --omit=dev`, copies `dist/` and `assets/`, installs `alsa-utils` only                        |

Notes:

- Debian slim, not Alpine: `aplay` and ALSA behave predictably on glibc. Image
  size is not a concern for one site. The image is multi-arch, so it runs on an
  arm64 NVIDIA (Jetson) host as well as x86.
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
    init: true # reaps player zombies, forwards signals
    volumes:
      - ./config:/app/config:ro # a DIRECTORY holding config.json (see below)
      - data:/app/data # named volume: the event file (`ledger.enabled`), kept across updates
      - /dev/snd:/dev/snd # sound cards (live view of the host dir)
    device_cgroup_rules:
      - 'c 116:* rwm' # ALSA char devices, major 116 (verify with ls -l /dev/snd)
    ports:
      - '8000:8000' # both numbers = http.port in config.json. Restrict at the firewall to ANPR + kiosk hosts
    group_add:
      - '29' # host's `audio` group id, edit per host (quoted number)
    stop_grace_period: 15s
    healthcheck:
      test: ['CMD', 'node', 'dist/healthcheck.js']
      interval: 15s
      timeout: 3s
      retries: 3
    logging:
      driver: json-file
      options: { max-size: '20m', max-file: '5' }
volumes:
  data:
```

Why these choices:

- **`data` is a named volume, not a host folder.** Docker copies the image's `/app/data` (owned by the service user) into a new named volume, so the service can write to it on every host, whichever script version ran the update. A missing host folder would be created by Docker as root and be unwritable. `wb-controller ledger [lines]` shows the end of the file, and `wb-controller report` summarises a day from it ([18 §7.7](18-weighment-reconciliation.md)). `uninstall` keeps the volume.

- **Mount the directory, not the file.** A single-file bind mount pins the
  file's inode. An editor that saves by replacing the file leaves the running
  container looking at the old, deleted file. A directory mount always shows
  the current file.
- **`/dev/snd` as a volume plus `device_cgroup_rules`, not `devices:`.** With
  `devices:` the container fails to _create_ if the sound cards are not yet
  enumerated at host boot, and `restart: unless-stopped` does not recover from
  a create error. The volume form starts regardless, and a replugged card shows
  up inside the container because it is the same host directory. A card that
  was unplugged during a play fails that play (warn, best effort).
- **`http.port` coupling.** The compose `ports` mapping and the healthcheck both
  depend on `http.port`. The default is `8000`. If a site changes it, change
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

The controller plays on the host's **default** audio output. Nothing is
configured and no device names are needed.

1. Plug in the sound card (or use the on-board one). `aplay -l` on the host
   lists the cards. Card 0 is the default unless the host says otherwise.
2. To make another card the default, set it in `/etc/asound.conf` on the host.
   The container reads the host's `/dev/snd` only, so the container's own
   `/etc/asound.conf` decides. Keep one card on the host if you can.
3. Find the `audio` group id with `getent group audio` and write it into `group_add` in the compose file. It is a number in the compose file, not a variable.
4. The host must not hold the card from another process.
5. Cards plugged in after boot are visible without a container restart (see §2).
   If a play fails after a replug, restart the container once.
6. If the host runs PulseAudio or PipeWire (common on a Jetson desktop image),
   it can hold the card, and `aplay` in the container then fails with `Device or
resource busy`. Use a headless host, or stop the sound server.
7. Commissioning: `wb-controller bench audio left` must be audible. A play with no usable
   output logs `audio_failed` with the ALSA message.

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
- Outbound: ADAM `:502`, LED `:80`, kiosk `:5555` (**ASSUMED**).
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

| Event                   | Behaviour                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker stop`           | `SIGTERM`, graceful shutdown per [07 §4](07-failure-modes.md), 15 s grace, 12 s internal hard limit                                                                                                                                               |
| Crash or host power cut | Docker restarts it. State is lost (D4). Boot forces both barrier coils OFF and blanks both LEDs ([03 §5](03-cycle-flow.md))                                                                                                                       |
| Host reboot             | `wb-controller.service` (enabled by the installer) starts after Docker and brings the container up. Docker's `restart: unless-stopped` covers crashes. See §8                                                                                     |
| Auto-update             | `wb-controller-update.timer` runs every minute (2 min after boot). See §8                                                                                                                                                                         |
| Upgrade                 | `wb-controller update`: pulls the new tag first, refuses while a cycle is running (`--force` overrides), validates `config.json` against the new image, restarts, waits for healthy, and goes back to the old tag on its own if it is not healthy |
| Rollback                | `wb-controller rollback` runs the previous tag. No migrations exist                                                                                                                                                                               |

### Operator TUI

Run on the host: `wb-controller tui` (on a dev checkout: `./wb-tui`). The admin socket lives
inside the container and is never published. The TUI needs a terminal of at
least 100 × 30. Several can run at once. `--readonly` hides every action.

### Bench and the live service

`bench` is not a program on the host. On a site it is a `wb-controller` subcommand:
`wb-controller bench sensors`, `wb-controller bench led left TEST`,
`wb-controller bench audio left`, `wb-controller bench barrier left`,
`wb-controller bench kiosk 12345`. In a source checkout it is
`docker compose exec wb-controller node dist/bench.js <command>`. Elsewhere in
these docs `bench <command>` is shorthand for either form.

Both open a Modbus TCP connection to the same ADAM, and ADAM modules limit
concurrent connections. Rules:

- `bench sensors`, `bench audio`, `bench led` are safe while the service runs.
  For live manual actions use the TUI instead of `bench barrier`.
- `bench barrier` and `bench kiosk` **refuse to run** while the service
  answers on the compose network, so stop it first
  (`docker compose stop wb-controller`). `bench barrier` asks for typed
  confirmation as well ([09 §6](09-testing-strategy.md)).

### 6.1 Versioning

Releases are SemVer git tags `vX.Y.Z`. The tag must equal `package.json` and
`VERSION` in `src/service.ts` (`scripts/release.sh` bumps both). The image is
`ghcr.io/dharmendrashah/wb-hardware-controller:X.Y.Z` (no `v`, multi-arch
amd64 and arm64). `latest` is never pushed and never used on a site: the
installer resolves "latest" to a concrete version and records it in
`/opt/wb-controller/.env`.

## 7. CI and release

`ci.yml`, on each push to `main` and each pull request:

- lint, typecheck, tests, build, image smoke test;
- `shellcheck` on `deploy/` and `scripts/`;
- an installer test on a real systemd runner: fresh install, autostart enabled,
  update, rollback, container kill (Docker brings it back), uninstall.

`release.yml`, on a tag `vX.Y.Z`:

1. **verify**: tag equals `package.json` and `VERSION`, the commit is on
   `main`, lint, typecheck, tests, build, shellcheck.
2. **image**: buildx, amd64 and arm64, push `X.Y.Z` to GHCR, smoke test the
   pushed image.
3. **release**: `gh release create` with generated notes (a tag with `-`, like
   `v0.2.0-rc.1`, is a prerelease) and these assets: `install.sh` (the version
   baked in), `wb-controller`, `docker-compose.yml`,
   `docker-compose.audio.yml`, `docker-compose.camera.yml`, `wb-controller.service`,
   `wb-controller-update.service`, `wb-controller-update.timer`,
   `config.example.json`, `SHA256SUMS`.

To cut a release: `scripts/release.sh 0.2.0 --push` from a clean, up-to-date
`main`.

## 8. Installing on an edge device

```sh
curl -fsSL https://github.com/dharmendrashah/weighbridge-anpr/releases/latest/download/install.sh | sudo bash
```

Needs Linux with systemd on amd64 or arm64. The script is safe to run again.
It installs Docker if missing, verifies the release files against
`SHA256SUMS`, pulls the image, and lays out:

| Path                                                                                             | What                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/opt/wb-controller/docker-compose.yml`, `docker-compose.audio.yml`, `docker-compose.camera.yml` | production compose (audio file only if `/dev/snd` exists; camera file only if config has a `cameras` key and Docker has the `nvidia` runtime, see 19)                                  |
| `/opt/wb-controller/.env`                                                                        | `WB_VERSION`, `WB_PREVIOUS`, image, repo. Written by the tooling                                                                                                                       |
| `/opt/wb-controller/logs/<container id>.log.gz`                                                  | the logs of each earlier container, written when the service stops (an update deletes the container and its Docker logs). The newest 20 are kept. List with `wb-controller saved-logs` |
| `/opt/wb-controller/config/config.json`                                                          | the site config. Created once, never overwritten, mode 600, owner uid 1000                                                                                                             |
| `/usr/local/bin/wb-controller`                                                                   | the operations CLI                                                                                                                                                                     |
| `/etc/systemd/system/wb-controller.service`                                                      | start at boot                                                                                                                                                                          |
| `/etc/systemd/system/wb-controller-update.{service,timer}`                                       | auto-update, every minute                                                                                                                                                              |

A first install does **not** start the controller: the example config points at
reference addresses. It prints the generated ANPR bearer token; the operator
runs `wb-controller config` (edits, validates, offers a restart) and then
`wb-controller start`. `WB_CONFIG=/path/config.json` installs a ready config
and starts at once. Running the installer again on an installed host is an
update (same as `wb-controller update`).

Options (environment, after `sudo`): `WB_VERSION`, `WB_CONFIG`, `WB_FORCE=--force`,
`WB_SKIP_DOCKER_INSTALL=1`, `GHCR_USER` + `GHCR_TOKEN` (private image).

The unit is `Type=oneshot` with `RemainAfterExit`, ordered after
`docker.service` and the network. At boot it validates `config.json` with the
image's own loader; an invalid config means the controller does not start and
the reason is in `journalctl -u wb-controller`.

### Auto-update and cleanup

The installer turns on `wb-controller-update.timer` (`WB_AUTO_UPDATE=0` skips it,
`wb-controller auto-update on|off` toggles it). Each run asks GitHub for the
latest release (stable only, prereleases never count) every minute, so a host
is on a new release within about 2 minutes of the release workflow ending (the
check is one HEAD request to github.com, not the rate-limited API). It installs it through
the same path as `wb-controller update`, but only when all of these hold:

- the service is running (a stopped service stays stopped);
- the release is newer than the installed version (never a downgrade);
- no vehicle cycle is running; otherwise it retries at the next check;
- the version was not rolled back, and its config check did not fail, on this
  host (`WB_SKIP` in `.env`). A newer release is tried again. `wb-controller
update` clears it.

A failed download or pull is not marked: it is retried at the next check. A bad
release rolls back on its own (health check) and is not retried. The release
workflow publishes the GitHub release as a draft and makes it public only once
every file is uploaded, so a host never sees a release without its `install.sh`. Output
is in `journalctl -u wb-controller-update`.

After every switch the host keeps only the running image and the previous one
(for `rollback`) of this image; the older versions are removed. Other images on
the host are never touched.

`wb-controller`: `status`, `start|stop|restart`, `logs [-f]`, `tui`, `bench`,
`config`, `update [version]`, `auto-update [on|off]`, `rollback`, `version`, `uninstall [--purge]`.
`stop` and `restart` refuse while a cycle is running unless `--force`.
