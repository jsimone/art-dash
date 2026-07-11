# art-dash

Turn a Samsung Frame TV into a smart dashboard. `art-dash` pushes images to the
TV's **art mode** over the local network — no touching the TV — and exposes the
whole thing to an AI agent via **MCP** (stdio or HTTP), so an agent can generate
a dashboard image every few minutes and put it on the wall.

It is three things in one package:

- **A TypeScript library** (`FrameTVClient`, `DashboardService`) implementing the
  Frame TV art-mode websocket protocol natively: image upload over the TV's data
  socket, select/delete/list art, art mode on/off, pairing, Wake-on-LAN.
- **An MCP server** (`art-dash mcp`) with tools like `push_dashboard` and
  `get_status`, over stdio or streamable HTTP.
- **A CLI** for pairing and manual testing.

Works with Samsung Frame TVs (Tizen, 2016+). Hardened against the 2022+ art API;
the legacy variant is auto-detected. Unofficial — not endorsed by Samsung.

## Install

```sh
npm install
npm run build     # emits dist/; CLI at dist/cli.js
```

Node 20+ required.

## Guided setup

If you use a coding agent (Claude Code, Cline, ...), the `tv-setup` skill in
`.claude/skills/tv-setup/` walks you through discovery, config, pairing, and
verification, including troubleshooting for the common failure modes (TV
asleep/off-network, pairing popup not appearing, deny cooldowns). Helper
scripts also work standalone:

```sh
node scripts/discover-tvs.mjs        # find Samsung TVs on the local network
node scripts/make-test-image.mjs     # generate a 3840x2160 test pattern
```

## Configure

Point it at your TVs (find each IP under TV Settings → General → Network →
Network Status; the MAC is on the same screen and only needed for Wake-on-LAN).
Create `~/.art-dash/config.json` with one entry per TV:

```json
{
  "defaultTv": "kitchen",
  "tvs": {
    "kitchen":    { "ip": "192.168.1.50", "mac": "AA:BB:CC:DD:EE:01" },
    "livingroom": { "ip": "192.168.1.51", "mac": "AA:BB:CC:DD:EE:02" }
  }
}
```

Per-TV fields: `ip` (required), `mac` (enables `wake_tv`), `appName`,
`stateFile`. Each TV pairs and tracks its images independently (state defaults
to `~/.art-dash/state.<name>.json`). Commands and tools target `defaultTv`
unless a TV is named via `--tv <name>` (CLI) or the `tv` parameter (MCP).

For a single TV, the flat legacy form still works — it behaves as one TV named
`default` with state in `~/.art-dash/state.json`:

```sh
export ARTDASH_TV_IP=192.168.1.50
export ARTDASH_TV_MAC=AA:BB:CC:DD:EE:FF   # optional, enables wake_tv
```

or `{ "tvIp": "192.168.1.50", "tvMac": "AA:BB:CC:DD:EE:FF" }` in the config file.

Other knobs: `ARTDASH_STATE_FILE`, `ARTDASH_APP_NAME` (name shown on the TV's
permission prompt), `ARTDASH_TIMEOUT_MS`, `ARTDASH_CONFIG`. CLI flags
`--ip/--mac/--config` override; with multiple TVs they apply to the selected TV.

## Pair once

The first connection triggers a permission prompt on the TV:

```sh
node dist/cli.js pair    # or: npm run dev -- pair
node dist/cli.js pair --tv livingroom   # pair a specific TV
```

Approve **Allow** on the TV within 60 seconds. The token is saved to the state
file and reused from then on. With multiple TVs, pair each one once.

## CLI

```sh
art-dash tvs                        # list configured TVs; * default
art-dash status                     # reachability, model, art mode, tracked images
art-dash push dashboard.png         # upload → display → delete previous push
art-dash push dash.png --tv livingroom   # any command takes --tv <name>
art-dash push dashboard.png --keep 2 --matte none
art-dash upload image.png           # upload without displaying
art-dash list                       # tracked=true marks images art-dash uploaded
art-dash select MY_F0042
art-dash delete MY_F0042 [--force]  # tracked-only unless --force
art-dash artmode on|off
art-dash wake                       # Wake-on-LAN (needs MAC)
art-dash mcp [--http] [--port 8787] [--bind 127.0.0.1]
```

Images should be pre-rendered at the TV's resolution — **3840×2160** for a 4K
Frame — as PNG or JPEG. `art-dash` does not resize.

## MCP server

### stdio (recommended for local agents)

```json
{
  "mcpServers": {
    "art-dash": {
      "command": "node",
      "args": ["/path/to/art-dash/dist/cli.js", "mcp"],
      "env": { "ARTDASH_TV_IP": "192.168.1.50", "ARTDASH_TV_MAC": "AA:BB:CC:DD:EE:FF" }
    }
  }
}
```

### HTTP (long-running daemon)

```sh
ARTDASH_TV_IP=192.168.1.50 node dist/cli.js mcp --http --port 8787
```

MCP endpoint: `http://127.0.0.1:8787/mcp` (streamable HTTP, stateless);
`GET /health` for liveness. Binds localhost by default — use `--bind 0.0.0.0`
only on a network you trust, since the server controls your TV.

### Tools

Every TV-facing tool takes an optional `tv` parameter naming a configured TV
(see `list_tvs`); omitted, it targets the default TV. Operations on different
TVs run in parallel; per TV they are serialized.

| Tool | What it does |
|---|---|
| `list_tvs` | List configured TVs: name, IP, pairing state, which is default. |
| `push_dashboard` | **The 5-minute-loop tool.** Upload `image_path`, display it, delete previously pushed dashboard images (keeps `keep`, default 1). Returns `content_id`, `deleted`, `warnings`. |
| `upload_image` | Upload without displaying (still tracked for cleanup). |
| `set_active_art` | Display a given `content_id`. |
| `list_art` | List the art library; `tracked: true` marks images this server uploaded. |
| `delete_art` | Delete by id; refuses images it didn't upload unless `force: true`. |
| `get_status` | Reachability, model, power state, art mode, current art, tracked ids. Never fails. |
| `art_mode_on` / `art_mode_off` | Toggle art mode. |
| `wake_tv` | Wake-on-LAN + wait until the TV responds (needs MAC configured). |

Tools take a **file path**, not image bytes — have the generating agent write
the PNG to disk and pass the path; multi-megabyte base64 in tool arguments
wastes agent context.

The dashboard loop is then simply: generate `dash.png` → call
`push_dashboard {"image_path": "/tmp/dash.png"}` → done. Storage never fills up
because each push deletes the previous one, and cleanup only ever touches images
art-dash itself uploaded — your own art collection is never deleted.

## Library

```ts
import { DashboardService, StateStore, loadConfig } from 'art-dash'

const config = loadConfig()
const service = new DashboardService(config, new StateStore(config.stateFile))
const { contentId, deleted } = await service.pushDashboard('/tmp/dash.png')
service.close()
```

## Development

```sh
npm test              # vitest against a scripted mock TV (no hardware needed)
npm run typecheck
npm run dev -- status # run the CLI from source
```

### Verifying against a real TV

1. `art-dash pair` — approve the prompt on the TV.
2. `art-dash status` — expect `reachable: true`, `frameTvSupport: true`.
3. `art-dash push test.png` twice — the second push should report the first
   image in `deleted`, and the TV should be showing the new image.
4. `art-dash artmode off` then `on`.
5. Power the TV fully off, then `art-dash wake`.

Protocol quirks vary by firmware; anything model-specific lives in
`src/tv/protocol.ts` behind the modern/legacy variant switch.

## How it works

- **Control**: websocket channels on port 8002 (`samsung.remote.control` for
  pairing/keys, `com.samsung.art-app` for art operations), token auth, messages
  as `ms.channel.emit` envelopes carrying `art_app_request` events.
- **Upload**: a `send_image` request makes the TV open a one-shot data socket;
  the image travels there with a 4-byte length-prefixed JSON header, then the
  TV announces the new `content_id` via an `image_added` event.
- **State**: `~/.art-dash/state.json` holds the pairing token and the ids of
  every image art-dash uploaded (the cleanup allowlist), written atomically.

Protocol reverse-engineering credit: [samsung-tv-ws-api](https://github.com/xchwarze/samsung-tv-ws-api)
(xchwarze, Nick Waterton, Matthew Garrett) and [samsung-frame-connect](https://github.com/foxxyz/samsung-frame-connect).

## License

Apache-2.0
