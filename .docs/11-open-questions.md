# 11 — Open Questions and Assumptions

Ranked by risk. Each question lists the assumption the docs currently make,
and what breaks if it is wrong. Answer at the site during Phase 5, or earlier
by phone.

| # | Priority | Question | Current assumption | If wrong |
|---|----------|----------|--------------------|----------|
| Q1 | ~~High~~ | ~~Barrier relay one-pulse or toggle?~~ | **Resolved:** the controller can only open a barrier. The barrier closes by itself. | n/a |
| Q2 | ~~High~~ | ~~Do the kiosk and ANPR agree on the vehicle number string?~~ | **Resolved (site, 2026-12-14):** we push the number as "the vehicle we expect" and the kiosk always accepts it. ANPR's number is the one printed. The callback echo is still checked at commissioning step 6. Matching uses normalisation. | n/a |
| Q3 | ~~Medium~~ | ~~Which LED IP is left and right?~~ | **Resolved:** comes from `config.json` (`led.left.host`, `led.right.host`), same as the ANPR config. The physical left/right mapping is still checked by `bench led` at commissioning. | n/a |
| Q4 | Medium | Are ADAM channel addresses (coils 16/17, DI 0/1/2) the same on the new site? | **Accepted (2026-12-14):** assume the same as the reference, verify with `bench sensors` and `bench barrier` before anything moves; a different channel is a `config.json` change only. | Wrong barrier or no sensor. Caught by `sensors` and `barrier`. |
| Q5 | Medium | Is the callback body exactly the Python `message` shape? | **Accepted (2026-12-14):** assume the Python `message` shape. Commissioning step 6 is a go/no-go gate; a different shape changes only the callback body parser. | Kiosk integration fails. Caught at commissioning step 6. |
| Q6 | Medium | Does ANPR ever send the rear plate or a re-read of the departing truck? Are the 10 s cooldown and 300 s recent window right? | **Accepted (2026-12-14):** yes, keep both guards at 10 s and 300 s. Review the logs after a week and tune. | A ghost cycle for a leaving truck. Tune or drop the guards. |
| Q7 | Medium | Is "aage badho" the same clip for LEFT and RIGHT? | **Accepted (2026-12-14):** one clip for both sides. A second clip means a per-side mapping in `audio.clips`, built only if asked. | Add a second clip and a per-side mapping. |
| Q8 | Medium | Which audio output does each site use? | **Superseded (2026-12-14):** the controller plays on the host's default output, with no device names ([02 §5](02-hardware.md), [08 §3](08-docker-deployment.md)). Left and right play on the same output. Run `bench audio left` and confirm it is audible. | Prompts silent, or on the wrong speaker if the host default is wrong. |
| Q9 | Medium | Does ANPR follow the contract in [05 §2](05-api-contracts.md): client timeout at least 8 s, retry `409` every 1–3 s, keep re-sending a `202`'d vehicle every 3–5 s while it is in view? | **Accepted by the product owner:** ANPR will be changed to follow it. Verified at commissioning step 8. | A vehicle is silently dropped, or a lost `202` is mistaken for a second vehicle. |
| Q10 | Low | Is S3 still damaged? Is S1 reliable? | **Accepted (2026-12-14):** S2 is the only essential sensor. Check S1 and S3 at commissioning and remove a bad one from `sensors.ends` (no code change). | Remove from `sensors.ends` in `config.json`. No code change. |
| Q11 | Medium | What happens with the longest and shortest legal truck (S2 flicker, overrun onto S3, driver stops short)? Is one "aage badho" enough? | **Accepted (2026-12-14):** start with the defaults (5 s stable, 180 s timeout, one prompt) and tune from the commissioning test with the longest, shortest and stopping-short trucks. | Tune `cycle.positionStableMs` / `positionTimeoutS`, or add a repeat prompt. Decided only from the commissioning test. |
| Q12 | ~~Low~~ | ~~Does the site want an operator override?~~ | **Resolved (product owner):** yes. A host-local TUI with manual open, reset, force finish, hold, emergency: [13](13-operator-tui.md). | n/a |
| Q13 | Low | Should anything restore state after a restart? | **Accepted (2026-12-14):** no restore (D4). Boot forces coils OFF and blanks LEDs; a hold is not kept. Revisit if restarts become frequent. | Revisit if restarts happen often. |
| Q14 | ~~Medium~~ | ~~Are the entry and exit lanes separate?~~ | **Resolved (site):** **no**, one shared lane. The exit barrier is the other side's entry barrier. Accepted risk and a site traffic rule: [07 §6](07-failure-modes.md) item 7. | n/a |
| Q15 | ~~High~~ | ~~Is the kiosk idempotent for a repeated `vehicleNo` push?~~ | **Resolved (site):** yes. The kiosk carries on with the last number it was given. `kiosk.retryAttempts` stays 3. | n/a |
| Q16 | ~~Medium~~ | ~~Can ADAM fall back to OFF without the PC?~~ | **Resolved (site):** **no**. Accepted residual risk with software and power mitigations: [02 §3](02-hardware.md). | n/a |
| Q17 | ~~Medium~~ | ~~Can the site close the entry barrier within about 2 s, and is there a manual release?~~ | **Resolved (site):** yes to both. Verified at commissioning step 9. | n/a |
| Q18 | Medium | Do operators have SSH or console access to the controller host with permission to run `docker compose exec`, and a terminal of at least 100 × 30? Is an emergency key (`E`) wanted, or is a hardware e-stop already wired to open both barriers? | **Accepted (2026-12-14):** keep the `E` key. Ask the site whether a hardware e-stop exists; if so it is the authority and `E` is a software convenience. Confirm access and a 100 × 30 terminal at commissioning steps 16–19. | The TUI cannot be used, or two emergency paths disagree. Checked at commissioning steps 16–19. |
| Q19 | Medium | On the telnet LED signs, which port do they listen on, and does `!@` blank the sign? | **Assumed:** port `80` (the reference's `simple_text` example) and `!@` blanks both rows. The reference never clears the sign. | Commissioning: `bench led <side> --clear`, then `bench led <side> TEST`. If `!@` does not blank, use `! @` or a space per row. |

## How answers are recorded

Update the relevant doc, strike the assumption in this table, and note the
answer and date. Do not leave a resolved question open.
