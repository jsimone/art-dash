---
name: tv-setup
description: Walk the user through discovering, configuring, pairing, and verifying a Samsung Frame TV with art-dash. Use when the user wants to set up a (new or additional) TV, when a TV can't be found on the network, when pairing fails or no permission popup appears, or when pushes silently do nothing.
---

# Frame TV setup and pairing walkthrough

You are guiding a user through connecting art-dash to a Samsung Frame TV on
their local network. The user is physically near the TV and can press remote
buttons — use that. Work through the phases in order; each phase has a
troubleshooting tree built from real failures. Announce what you're doing at
each step and tell the user ahead of time when they'll need to act (especially
before the pairing popup).

Prerequisite: `npm install && npm run build` has been run (CLI at `dist/cli.js`).

## Phase 1 — Discover the TV

Run the scanner (dependency-free, scans every local /24 for the Samsung TV API
on port 8001):

```sh
node scripts/discover-tvs.mjs
```

Each TV prints as a JSON line with `ip`, `model`, `mac`, `frameTv`, `power`.
`frameTv: true` is required for art mode.

**If no TV is found (`NO_TVS_FOUND`)** — work this list top to bottom; these
are ordered by how often they were the actual cause:

1. **The TV is fully asleep.** A Frame that is "off" for more than a few
   minutes drops its entire network stack — it will not answer pings, port
   scans, SSDP, or mDNS, and Wake-on-LAN usually does NOT work before first
   setup. Ask the user to press the power button on the TV's remote so the
   screen shows art or live TV, wait ~60s for it to rejoin Wi-Fi, then rescan.
   A TV that is showing art DOES answer on port 8001, so "it's in art mode"
   plus "not found" means it's actually on a different network (next item).
2. **Wrong network.** The TV may be on a guest/IoT SSID (separate subnet) or
   have silently lost its Wi-Fi config. Ground truth is the TV's own screen:
   Settings → General → Network → Network Status shows connection state, IP,
   and MAC. If the subnet differs from the computer's, have the user join the
   TV to the same Wi-Fi as the computer, then rescan. (One of the user's TVs
   sat "in art mode" for months with no network at all.)
3. **Don't chase other Samsung MACs.** ARP entries with Samsung OUI prefixes
   (`d4:90:9c`, `a8:51:ab`, ...) but no open ports are phones or appliances,
   not the TV. Wake-on-LAN packets to them prove nothing.
4. After any fix, poll: rescan every ~15s for 2–3 minutes. TVs are slow to
   rejoin Wi-Fi after waking.

## Phase 2 — Write the config

Config is `~/.art-dash/config.json`, multi-TV format. Ask the user for a short
room name for each TV (e.g. `kitchen`, `livingroom`) — it becomes the `--tv`
flag and the MCP `tv` parameter. Preserve any TVs already in the file; set
`defaultTv` to the TV the user pushes to most.

```json
{
  "defaultTv": "kitchen",
  "tvs": {
    "kitchen": { "ip": "<ip>", "mac": "<mac>", "appName": "art-dash-mcp" }
  }
}
```

Record the `mac` from discovery — it enables `wake_tv` later. Confirm with
`node dist/cli.js tvs` (new TV listed, `paired: false`).

## Phase 3 — Pair

Pairing shows a permission popup ON THE TV that the user must approve.
**Before running anything**, tell the user:

- Go to the TV and watch the screen.
- The popup's real timeout is ~30 seconds (regardless of what the CLI prints).
- On some firmware the popup does not render while art mode is active — if
  they don't see it within a few seconds, press power to switch to live
  TV/source and stay there for the retry.

Then run:

```sh
node dist/cli.js pair --tv <name>
```

On success (`"paired": true`) go to Phase 4. On failure, diagnose by timing:

- **Failed after ~30s** (`connection closed before the channel was ready`):
  the popup appeared (or tried to) and nobody answered. Confirm the user saw
  it. If they didn't: exit art mode (popup rendering issue above), and check
  TV Settings → General → External Device Manager → Device Connection Manager:
  Access Notification must be On, and delete any stale entries for this app
  name in Device List.
- **Failed instantly**: the app name is in the TV's deny/cooldown state. A
  timed-out or denied prompt puts that name on ice — retries are auto-rejected
  for about a minute, in a pattern of one real 30s window followed by ~60s of
  instant rejections. Two ways out: wait 60–90s and retry, or switch to a
  fresh `appName` in the config entry (instantly resets the cooldown).
- **Retry loop**: if the user keeps missing the window, run pair in a loop for
  up to 3 minutes so a window is always open, and have them press Allow
  whenever the popup appears. Warn them the popup will reappear repeatedly.

The token lands in `~/.art-dash/state.<name>.json`. Never copy state files
between TVs — tokens and tracked-image lists are per-TV.

## Phase 4 — Verify end to end

1. `node dist/cli.js status --tv <name>` — expect `reachable: true`,
   `paired: true`, `frameTvSupport: true`. **Record `currentArt`** so you can
   restore it after testing.
2. Generate a test image (TVs need full-resolution 3840×2160; art-dash does
   not resize): `node scripts/make-test-image.mjs "TEST <NAME>" /tmp/tv-test.png`
3. Push twice — the second push must report the first image in `deleted`
   (proves upload, display, and cleanup all work):
   ```sh
   node dist/cli.js push /tmp/tv-test.png --tv <name>
   node dist/cli.js push /tmp/tv-test.png --tv <name>
   ```
   Ask the user to confirm the test pattern is on the TV (color bars, yellow
   corner markers).
4. **Leave the TV as you found it**: `select` the recorded `currentArt` back,
   then `delete` the remaining test image (both with `--tv <name>`).
5. Optional: `artmode off` then `on`; `wake` (only works with `mac` configured
   and often only after the TV has been set up once).

**If a push times out waiting for `image_added`** (upload appears to succeed,
then 40s timeout; TV drops the art channel ~60s later; no new image in
`list`): the TV silently discards uploads whose `send_image` request doesn't
carry the same UUID for `request_id`, `id`, and `conn_info.id`. art-dash
handles this since commit `f51d603` — make sure the build is current
(`git pull && npm run build`). The symptom is NOT image-format related: both
PNG and JPEG fail identically when correlation is broken.

## Phase 5 — Hand off

- Show `node dist/cli.js tvs` with everything paired.
- If an MCP server is already configured (Cline, Claude Code, etc.), no
  restart is needed — the server re-reads config per call. New TVs are
  immediately targetable via the `tv` parameter; `list_tvs` shows them.
- Remind the user: if a TV later "disappears", check it's awake and on the
  right Wi-Fi first (Phase 1 list) before debugging anything else.
