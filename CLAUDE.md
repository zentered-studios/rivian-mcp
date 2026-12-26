# CLAUDE.md

## Critical Safety Rule

**This project is READ ONLY against the Rivian API.** Never add GraphQL mutations that write, update, or send commands. The only allowed mutations are `CreateCSRFToken`, `Login`, and `LoginWithOTP` (authentication). No `sendVehicleCommand`, `setVehicleName`, `setChargingSchedules`, or any other write operation.

## Commands

This repo installs with vlt 1.10.1, not npm. `vlt-lock.json` is the lockfile. Install with `vlt ci && vlt build`. Add a package with `vlt install <name>` (`-D` for a dev dependency). Without a global vlt, write `npx -y vlt@1.10.1` for `vlt`. `vlt.json` installs from registry.npmjs.org and turns vlt telemetry off: keep both. Never run `npm install`: it ignores `vlt-lock.json` and writes `package-lock.json`. `vlt run` sets `FORCE_COLOR=1`, so strip color codes in tests that match output.

The `prepack` script stays on `npm run build`: the release job publishes with npm and has no global vlt.

```sh
vlt run typecheck && vlt run lint && vlt run test # full local gate
node --test test/format.test.ts                 # one test file
vlt run format                                  # biome check --write
vlt run build                                   # bundle src/ into dist/ (prepack runs it)
vlt run start                                   # run the MCP server from source
vlt run worker:dev                              # wrangler dev; optional .dev.vars can pin RIVIAN_EMAIL
vlt run worker:types                            # regenerate worker/worker-configuration.d.ts after wrangler.jsonc changes
vlt run gen:topic-schemas                       # regenerate worker/src/topic-schemas.ts from worker/proto
vlt exec -- wrangler deploy --dry-run           # build the Worker without deploying
```

Source and tests are TypeScript, run directly by Node's type stripping. Node does not strip types inside `node_modules`, so the published package ships the esbuild bundle in `dist/`.

## Architecture

| File                | Responsibility                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/mcp-server.ts` | Stdio entry point using MCP SDK v2 and `serveStdio`; registers login and query tools. A TTY or `logout` runs the CLI.      |
| `src/cli.ts`        | `ota`, `stats` and `logout` terminal commands.                                                                             |
| `src/prompt.ts`     | Masked password and OTP input.                                                                                             |
| `src/tools.ts`      | Seven live query tools shared by stdio and the Worker. `QueryContext` supplies the session and vehicle.                    |
| `src/rivian-api.ts` | Rivian GraphQL requests. API functions take `Session` first. Schema references come from `bretterer/rivian-python-client`. |
| `src/session.ts`    | Load, save, expire and delete `~/.rivian-mcp/session.json`.                                                                |
| `src/format.ts`     | Human-readable MCP and CLI responses.                                                                                      |
| `src/ui.ts`         | Terminal colors, progress bars, vehicle diagrams and tables.                                                               |

Every query tool sets `readOnlyHint: true`. The login tools `rivian_login` and `rivian_submit_otp` do not. Consult [.claude/skills/rivian-api/SKILL.md](.claude/skills/rivian-api/SKILL.md) for API endpoints, signatures and tested fields.

## Auth Flow

Local authentication stores session state in `~/.rivian-mcp/session.json`:

1. `createCsrfToken(session)` → `login(session, email, password)` → returns `{ mfa: true }` → OTP sent to user
2. `validateOtp(session, email, code)` → completes authentication; the caller saves the session
3. Later launches restore the session for up to 90 days. Rivian can expire it sooner.

Key headers: `Csrf-Token`, `A-Sess` (appSessionToken), `U-Sess` (userSessionToken).

There is no token refresh. Neither `bretterer/rivian-python-client` nor `kaedenbrinkman/rivian-api` documents a refresh operation for the gateway session, and `refreshToken` is stored but never used. An expired session needs a new sign-in. `gql()` throws `SessionExpiredError` for HTTP 401 and the GraphQL code `UNAUTHENTICATED` (`definite`), and for an empty answer (probable). HTTP 403, 404 and a non-JSON 200 are plain errors: the 404 in issue #86 was a retired endpoint, not an expired session. `query()` in `src/tools.ts` turns it into an `isError` result that ends with `QueryContext.signIn`. No error message holds a response body.

The CLI deletes `session.json` only on a `definite` expiry, or on the reason `OTP_TOKEN_EXPIRED` for a pending sign-in. Every other failure keeps the file. `clearSession(session)` deletes it only when it still holds the rejected tokens, because the MCP server writes the same file.

## Environment

`RIVIAN_EMAIL` and `RIVIAN_PASSWORD` are passed as env vars in the MCP server config.

## Style

- Pure ESM (`"type": "module"`), TypeScript with explicit `.ts` import extensions (`allowImportingTsExtensions`, `erasableSyntaxOnly`). No enums, namespaces or parameter properties
- Biome: single quotes, no semicolons, 2 spaces, width 100
- Plain functions in the shared core; the Worker uses a `DurableObject` subclass
- GraphQL queries are inline template literals
- Shared query tools return readable text. Recorder tools also return structured data.
- Conventional commits are required: `feat:`, `fix:`, `chore:`, etc. Semantic-release uses these to determine version bumps and generate changelogs

## API Units & Values

- The API returns raw values with **no unit metadata**. `currentUser.settings.distanceUnit/temperatureUnit/pressureUnit` exist but may be `null`.
- `vehicleMileage` is in **meters** regardless of user setting (live: `47393698` = 47,394 km). Divide by 1000 for km. `distanceToEmpty` follows the user's in-vehicle distance setting.
- Round battery levels such as `48.600002` for display. Hide OTA placeholders: version `0.0.0`, an empty hash and zero progress.
- `cabinPreconditioningStatus` returns the string `"undefined"` when off. Filter it.

## Testing New Vehicle State Properties

Probe unknown fields one at a time via `getVehicleState(session, vehicleId, new Set(['fieldName']))`. The API returns `GRAPHQL_VALIDATION_FAILED` for non-existent fields and `null` for fields that exist but have no data. See `.claude/skills/rivian-api/references/vehicle-state-properties.md` for the full confirmed/rejected list.
External API docs: `../rivian-api/app/` (local clone of `kaedenbrinkman/rivian-api`).

## Adding New API Queries

1. Consult `.claude/skills/rivian-api/SKILL.md` for confirmed-working fields and what has already been tested
2. Add an exported function to `src/rivian-api.ts`
3. Every query goes to the gateway with `authHeaders()`. Rivian retired `/chrg/user/graphql` (404 HTML for every caller, 2026-12-13); its charging queries answer on the gateway
4. Use `vehicleState(id: $vehicleID)` for vehicle state. The variable is `vehicleID`, not `vehicleId`
5. Add formatting to `src/format.ts` and a shared query tool in `src/tools.ts`

## Cloudflare Worker (`worker/`)

Users deploy their own recorder with the Deploy to Cloudflare button or `npm run deploy`. See [docs/cloudflare.md](docs/cloudflare.md). The button creates a new GitHub repository, not a fork, and uses the `deploy` script to run D1 migrations.

Keep `wrangler.jsonc` at the repository root and free of account or resource IDs. Wrangler creates D1 and KV on the first deploy. Worker packages are `devDependencies` so npm users do not install them.

### Sign-in and ownership

`worker/src/index.ts` wraps `/mcp` in `@cloudflare/workers-oauth-provider`. Each request origin gets its own provider because the OAuth resource URL uses that origin. `provider.ts` holds the options, shared with the Recorder. OAuth state lives in `OAUTH_KV`.

The OTP post must stay safe to repeat: Safari posts it twice when it fills the code from Messages and drops the first request. Do not use the library's single-use `beginUpstream`/`finishUpstream` for it. The Recorder runs one code check per pending sign-in, completes the authorization itself and stores the redirect; a `__Host-` cookie binds the sign-in to the browser.

`oauth.ts` serves `/authorize` for password entry, then OTP entry. Only the owner's email can sign in. The optional `RIVIAN_EMAIL` secret pins the owner; otherwise the first accepted sign-in claims ownership. `logins.ts` stores the email as `owner` in Recorder storage. The secret is typed in `worker/src/env.d.ts`.

Both sign-in steps count against `LOGIN_LIMITER`. Pending sign-ins use separate `pending:<id>` entries, with a 10-minute TTL and a maximum of 5 entries (`pending.ts`). The recording session changes only after successful authentication. Users reconnect the connector when Rivian ends the session. `refreshTokenIdleTTL` in `provider.ts` keeps a connector grant alive while Claude refreshes it at least every 30 days; the library default expires it 30 days after sign-in.

Do not add a password secret or a Worker login tool. Keep `.dev.vars.example` absent: the Deploy button would prompt for every secret it listed. Sign-in cookies use `__Host-` and `Secure`; browsers send them to `localhost`, but most HTTP clients do not.

### Recording

One `Recorder` Durable Object holds the Rivian websocket using `graphql-transport-ws`. Each vehicle has `parallaxMessages` and `vehicleState` subscriptions. The recorder writes drives, charging samples, lock and power changes and other topic changes to D1. `drive.ts` contains the pure drive-state logic; `rivianSession()` supplies credentials to shared query tools.

The `vehicleState` subscription asks for GPS and the four door lock fields. Rivian allows one per vehicle. The subscription accepts the lock fields (verified live, 2026-12-13). When Rivian answers `state:<vehicleId>` with an `error`, or with a `next` carrying `errors`, the recorder resubscribes with the GPS-only query. `GRAPHQL_VALIDATION_FAILED` or `BAD_USER_INPUT` means the fields do not exist: GPS only until the object restarts. Other failures retry the lock query on the next connection; after 3 in a row with no lock value between them, the recorder stops trying until it restarts. `SUBSCRIPTION_LIMIT_EXCEEDED` is only reported. `state-events.ts` holds the pure lock logic: updates are partial, so the last value per door is kept; `locked` needs all four doors locked, `unlocked` needs one. `state_events` gets a row only when the value differs from the latest row and is newer, so replays on reconnect and after an eviction add none. `ts` is the vehicle's timestamp. The value `unknown` (lock and power) marks where the recorder stopped knowing: lock fallback to GPS only, session cleared, a connection that comes back after more than 10 minutes without a message (`SILENCE_MS`), or a watchdog alarm that finds the same silence while it lasts, stamped with the last message time. Only messages with data count as messages: an update with errors and no data does not. The watchdog persists the last message time at most once a minute, so the gap check survives an eviction. The first value after a marker is stored at the later of its own timestamp and its receipt. `parked.ts` counts time after a marker as unknown.

`topics.ts` lists every Parallax read topic upstream registers a decoder for: 75 in `ALL_TOPICS`. 68 (`TOPIC_RVMS`) get their own `ParallaxMessages` subscription with id `px:<rvm>:<vehicleId>`, so a rejected topic cannot take the others down. GNSS, odometer and power (`main: true`) arrive on the main subscription (id = vehicle id, `RVMS`); `onParallax` copies them into `topic_samples` before the drive and power handling. The 4 charging topics stay in `charge_samples`; `tableFor(rvm)` names the table. No topic is subscribed twice, and command topics never are. `topic_samples` gets one row per change: the raw base64 `payload`, plus `data` JSON for live-confirmed fields only (`decodeTopic`). A row needs a payload unlike the last stored one, at least `minMs` away in either direction: topics such as `device_table.vas_keyper.devices` send one message per item, each with its own timestamp. Replays hit the primary key and use none of the budget. GNSS and `vehicle.network.state` keep at most one row per 5 minutes, 17 topics one a minute, and `charging_graph_global` one per 10 minutes. The 60-second alarm writes the newest held-back change. Each vehicle and topic stores at most 120 rows an hour (`MAX_ROWS_PER_HOUR`). Write errors go to `lastError` and never reach drive, charging or power recording. A topic answered with `GRAPHQL_VALIDATION_FAILED` or `BAD_USER_INPUT` is left out until the object restarts; other failures retry on the next connection. Topic failures show in the `Extra topics:` line of `recorder_status`, not in `lastError`.

The topic tools decode topic rows at read time. `worker/proto/` holds upstream's read protos (MIT). `vlt run gen:topic-schemas` regenerates `topic-schemas.ts` from them, and a test fails when the committed file differs. Each sample has `confirmed` (live-checked values with units in the key, or null), `fields` and `field_notes`. `fields` (`topic-present.ts`) uses the upstream proto names with the unit appended to the key, short enum labels and ISO UTC times; `topic-meta.ts` holds the units, epochs and notes per field, and a title per topic for `list_topics`. `field_notes` names each field that upstream does not describe (`unknown_<n>`, `field_<n>`) or that is unconfirmed, such as tire `validity`. With `include_payload`, `upstream_fields` holds the raw upstream decode. Keep `confirmed` and `fields` labeled: `fields` is upstream meaning, not verified here. The tables hold saved places, navigation, every driver's keys with credential material, Wi-Fi and MAC addresses and the driver profile. The topic tools return them in full, except key credential bytes, which show as `<N bytes>` unless `include_payload` is set. `registerTools` calls `registerTopicTools` and `registerMetricTools` last.

`metrics.ts` names 33 metrics with units in the name, such as `range_km`, `tire_fl_bar` and `parked_24h_kwh`. Each has a `source`: `confirmed` against live payloads, or `upstream` meaning only. After each new `topic_samples` row, `storeTopic` writes its metric rows to the `metrics` table (migration `0006`) at the row's `ts`, with `INSERT OR IGNORE`. `parked_energy_distributions` is the exception: it stores every raw change, and its metric rows sit at `floor(ts / 600000) * 600000` with the latest row of that 10-minute bucket, written with `INSERT OR REPLACE` live and in the backfill, so both paths give the same rows. The 4 charging topics get no metric rows: the `metric_values` view and the metric tools read their values from `charge_samples` JSON. `metric_daily` aggregates `metric_values` per UTC day. A metric write failure goes to `lastError` as `Metric write failed (<rvm>)`, stores `metricsRepairFrom` and never touches topic, drive, charging or lock and power rows. The 60-second alarm backfills from `topic_samples`, 200 source rows per tick, at most `METRICS_DAILY_CAP` (30,000) metric rows per UTC day, with a cursor in Recorder storage. It runs when `METRICS_VERSION` changes and after a write failure. `recorder_status` shows `Metrics: version N, backfill done|running|paused (daily cap)` when the Recorder reports it; an older Recorder reports nothing and the line is left out. Rule: a change to how a metric value is computed bumps `METRICS_VERSION`, which rebuilds every row. A renamed or removed metric also ships a migration that deletes its old rows.

Close code 4420 reconnects after 2 seconds. Codes 4401 and 4403, the close reason `Unauthenticated` and an `UNAUTHENTICATED` subscription error check the session with one HTTP query (`getVehicles`): a working session backs off and reconnects, anything else clears it. Other errors back off from 10 seconds to 15 minutes. A 60-second alarm checks the connection. After `SILENCE_MS` without data it marks lock and power unknown and checks the session over HTTP, at most every 15 minutes: `definite` expiry clears the session, a working session gets a fresh socket, a probable expiry stays and is reported. The last error, its time and the sign-in time live in Recorder storage. `recorder_status` leads with `ok`, `STALE` or `signed out`. `parallax.ts` decodes base64 protobuf using field numbers from `bretterer/rivian-python-client`.

`gaps.ts` finds recording gaps in D1: a power `unknown` marker until the next known value (an hour or longer, `GAP_MIN_MS`), and an odometer change of 2 km or more between consecutive drives. `list_drives`, `show_stats` and `show_charging` list them as "Missing data" lines and in `gaps`.

### Tools and views

| Module                       | Responsibility                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| `mcp.ts`                     | Shared queries, `recorder_status`, `list_drives`, `get_drive`, `export_drive`, `get_parked_energy`. |
| `parked.ts`                  | Split parked time by lock or awake state and charging; delivered, pack and drain kW. Pure.          |
| `parked-answer.ts`           | Answer locked against unlocked from the buckets and write the tool text. Pure.                      |
| `topics.ts`                  | Recorded Parallax topics, table routing, write policy and confirmed decoders. Pure.                 |
| `topic-schemas.ts`           | Field table per topic, generated from `worker/proto` by `vlt run gen:topic-schemas`. Do not edit.   |
| `topic-decode.ts`            | Decode topic payloads at read time into `confirmed` values and upstream `fields`. Pure.             |
| `topic-meta.ts`              | Topic titles, and units, epochs and notes per field for the topic tools. Pure.                      |
| `topic-present.ts`           | Readable topic fields: unit keys, enum labels, ISO times and field notes. Pure.                     |
| `topic-tools.ts`             | `list_topics`, `get_topic_snapshot`, `get_topic_history`, `list_state_events`; read by table.       |
| `metrics.ts`                 | Metric catalog, `METRICS_VERSION` and the decode from topic rows to metric rows. Pure.              |
| `metric-tools.ts`            | `list_metrics` and `get_metric_series` over `metrics` and the charging JSON in `charge_samples`.    |
| `gaps.ts`                    | Find recording gaps: silences from power markers, odometer jumps between drives. Pure.              |
| `enrich.ts`                  | Add places, energy and elevation to drive rows using `geocode.ts` and `battery.ts`.                 |
| `export.ts`                  | Build `roadbook.drive/1`, GeoJSON and GPX. The schema is in [docs/roadbook.md](docs/roadbook.md).   |
| `simplify.ts`, `timezone.ts` | Pure route and time helpers.                                                                        |
| `apps.ts`                    | Register `show_status`, `show_drive`, `show_stats` and `show_charging`.                             |
| `status.ts`                  | Build the `show_status` payload and text from live state and recorded metrics. Pure.                |
| `worker/ui/`                 | Render the MCP Apps views. `npm run worker:build` bundles them into `worker/dist/app.html`.         |

### Storage, tests and presentation

D1 migrations live in `worker/migrations/`. Timestamps are Unix epoch milliseconds. Add a new migration for each schema change; never edit an applied migration.

Worker modules import the core through relative paths such as `../../src/tools.ts`. Tests in `worker/test/` use mocked bindings for recorder and login behavior, and in-memory SQLite for D1 queries. Live Worker and Rivian behavior requires separate verification.

Keep the amber-on-forest-green palette consistent across `worker/ui/app.css`, `STYLE` in `worker/src/oauth.ts` and `src/ui.ts`. Do not use Rivian's logo, wordmark or brand colors. Sign-in pages must identify the project as unofficial.
