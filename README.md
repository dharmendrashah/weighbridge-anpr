# wb-hardware-controller

Weighbridge hardware controller: two boom barriers, platform position sensors, two LED signs,
two speakers and the kiosk hand-off. Strict TypeScript on Node.js, one Docker container per
weighbridge. The design is in [`.docs/`](.docs/README.md).

## Install on an edge device

```sh
curl -fsSL https://github.com/dharmendrashah/weighbridge-anpr/releases/latest/download/install.sh | sudo bash
sudo wb-controller config      # set ADAM, LED, kiosk addresses, passwords
sudo wb-controller start
```

Pin a version with `... | sudo WB_VERSION=0.1.0 bash`.
It installs Docker if missing, starts at boot and restarts after a crash. It then keeps itself
up to date: a check every minute installs each new GitHub release when no vehicle cycle is running
(`wb-controller auto-update off` to stop), rolls back a release that doesn't come up healthy,
and removes old images (keeps the running and the previous one). Run the same command again to update by hand. Day to day:

```sh
wb-controller status | logs -f | tui
wb-controller watchman             # what is wrong right now, in plain words (exit 0 none, 1 problems)
wb-controller bench sensors | audio left | led left TEST   # commissioning; `bench` alone is not a command
wb-controller update [version]     # refuses mid-cycle, rolls back by itself if not healthy
wb-controller rollback
wb-controller uninstall [--purge]
```

Details: [`.docs/08-docker-deployment.md`](.docs/08-docker-deployment.md).

## Ordered waiting (0.6.0, off by default)

`queue.enabled: true` lets the camera's own 2 s retries form the line: the first plate to
retry goes first, the rest get `409` with a `reason` and `position`, and the next truck is
let in once the last one has driven off the bridge (`cycle.handoverS`). The bridge is
bidirectional, so `sensors.ends` must list the LEFT end first, then the RIGHT. The TUI gets
**O** (skip) and **N** (call next). Deploy the image first, then add the keys (the config is
strict); see [`.docs/06-configuration.md`](.docs/06-configuration.md) and
[`.docs/15-execution-plan.md`](.docs/15-execution-plan.md). The default `http.port` is 8000.

### Driver signs and voice (0.7.0, same flag)

With `queue.enabled` one writer drives both LED signs (`<plate> GO`, `<plate> KIOSK`, `EXIT`,
`<plate> WAIT`, `STOP`) and the speaker says GO, KIOSK, EXIT and OPERATOR, each naming its
side. The six clips are optional config keys (`audio.clips.goLeft`, `goRight`, `kiosk`,
`exitLeft`, `exitRight`, `operator`); a missing key is silent. Candidates are in
`assets/audio/`. Try one with `wb-controller bench audio left goLeft`. See
[`.docs/14-real-world-scenarios.md`](.docs/14-real-world-scenarios.md) section 5.

## Release

```sh
scripts/release.sh 0.2.0 --push    # bumps package.json + src/service.ts, tests, tags v0.2.0, pushes
```

The tag starts `release.yml`: it verifies, pushes `ghcr.io/dharmendrashah/wb-hardware-controller:0.2.0`
(amd64 + arm64) and publishes the GitHub release with the installer and its checksums.
One-time setup: make the GHCR package public (or give each site `GHCR_USER`/`GHCR_TOKEN`).

## Run locally

```sh
cp config.example.json config/config.json      # edit hosts, coils, tokens
docker compose up -d --build
./wb-tui                                       # operator TUI (--readonly, --operator <name>)
docker compose exec wb-controller node dist/bench.js sensors   # commissioning tool
```

The service reads only `/app/config/config.json`: no environment variables, no flags.

## Develop

```sh
npm ci
npm run lint && npm run typecheck && npm test
npm run build
```

`src/dev.ts` runs the service against fakes on localhost (not shipped in the image).

## Layers (enforced by ESLint)

`domain` ← `application` ← `infrastructure`; `tui` and `infrastructure` share only `admin-contract`.
`service.ts` and `main.ts` are the composition root.
