# wb-hardware-controller

Weighbridge hardware controller: two boom barriers, platform position sensors, two LED signs,
two speakers and the kiosk hand-off. Strict TypeScript on Node.js, one Docker container per
weighbridge. The design is in [`.docs/`](.docs/README.md).

## Run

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
