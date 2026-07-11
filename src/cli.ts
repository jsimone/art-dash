#!/usr/bin/env node
import { loadConfig, type ConfigOverrides } from './config.js'
import { ArtDashError, toArtDashError } from './errors.js'
import { serveHttp, serveStdio } from './mcp/server.js'
import { DashboardService } from './service/dashboard.js'
import { ServiceRegistry } from './service/registry.js'
import { StateStore } from './state.js'

const USAGE = `art-dash — push dashboard images to Samsung Frame TVs' art mode

Usage: art-dash [--tv <name>] [--ip <tv-ip>] [--mac <tv-mac>] [--config <file>] <command>

Commands:
  pair                      First-time pairing; approve the prompt on the TV
  status                    TV reachability, art mode state, tracked images
  tvs                       List configured TVs and which is the default
  push <image> [--matte m] [--keep n]
                            Upload image, display it, clean up older pushes
  upload <image> [--matte m]
                            Upload without displaying
  list                      List artworks (tracked = uploaded by art-dash)
  select <content-id>       Display a specific artwork
  delete <content-id...> [--force]
                            Delete artworks (tracked-only unless --force)
  artmode <on|off>          Toggle art mode
  wake                      Wake the TV via Wake-on-LAN (needs --mac / ARTDASH_TV_MAC)
  mcp [--http] [--port n] [--bind addr]
                            Run the MCP server (stdio by default)

With multiple TVs configured, --tv <name> picks the target (default: the
config's defaultTv). Configuration: flags > env (ARTDASH_TV_IP, ARTDASH_TV_MAC,
ARTDASH_STATE_FILE, ARTDASH_APP_NAME, ARTDASH_TIMEOUT_MS, ARTDASH_CONFIG)
> ~/.art-dash/config.json
`

interface ParsedArgs {
  command?: string
  positional: string[]
  flags: Map<string, string | true>
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = []
  const flags = new Map<string, string | true>()
  const valueFlags = new Set(['tv', 'ip', 'mac', 'config', 'matte', 'keep', 'port', 'bind', 'timeout'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      if (valueFlags.has(name)) {
        const value = argv[++i]
        if (value === undefined) throw new ArtDashError('CLI', `--${name} requires a value`)
        flags.set(name, value)
      } else {
        flags.set(name, true)
      }
    } else {
      positional.push(arg)
    }
  }
  const [command, ...rest] = positional
  return { command, positional: rest, flags }
}

function configOverrides(args: ParsedArgs): ConfigOverrides {
  const overrides: ConfigOverrides = {}
  const tv = args.flags.get('tv')
  const ip = args.flags.get('ip')
  const mac = args.flags.get('mac')
  const configFile = args.flags.get('config')
  if (typeof tv === 'string') overrides.tv = tv
  if (typeof ip === 'string') overrides.tvIp = ip
  if (typeof mac === 'string') overrides.tvMac = mac
  if (typeof configFile === 'string') overrides.configFile = configFile
  return overrides
}

function buildService(args: ParsedArgs): DashboardService {
  const config = loadConfig(configOverrides(args))
  const state = new StateStore(config.stateFile)
  for (const warning of state.warnings) console.error(`warning: ${warning}`)
  return new DashboardService(config, state)
}

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2))
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  if (!args.command || args.flags.has('help')) {
    console.log(USAGE)
    process.exit(args.command ? 0 : 1)
  }

  if (args.command === 'mcp') {
    // The registry resolves config and builds services lazily per TV, so the
    // MCP server starts even if TVs are off or config is incomplete; tool
    // calls surface config errors as results.
    const registry = new ServiceRegistry(configOverrides(args))
    if (args.flags.has('http')) {
      const port = Number(args.flags.get('port') ?? 8787)
      const bind = args.flags.get('bind')
      await serveHttp(registry, { port, host: typeof bind === 'string' ? bind : undefined })
      console.error(`art-dash MCP server listening on http://${typeof bind === 'string' ? bind : '127.0.0.1'}:${port}/mcp`)
    } else {
      await serveStdio(registry)
    }
    return // keep process alive; transports hold the event loop
  }

  if (args.command === 'tvs') {
    print(new ServiceRegistry(configOverrides(args)).list())
    return
  }

  const service = buildService(args)
  try {
    switch (args.command) {
      case 'pair': {
        console.error(`Connecting to TV "${service.config.tvName}"… approve the permission prompt on the TV (waiting up to 60s)`)
        print(await service.pair())
        break
      }
      case 'status': {
        print(await service.status())
        break
      }
      case 'push': {
        const image = args.positional[0]
        if (!image) throw new ArtDashError('CLI', 'push requires an image path')
        const matte = args.flags.get('matte')
        const keep = args.flags.get('keep')
        print(
          await service.pushDashboard(image, {
            matte: typeof matte === 'string' ? matte : undefined,
            keep: typeof keep === 'string' ? Number(keep) : undefined,
          }),
        )
        break
      }
      case 'upload': {
        const image = args.positional[0]
        if (!image) throw new ArtDashError('CLI', 'upload requires an image path')
        const matte = args.flags.get('matte')
        print(await service.uploadOnly(image, { matte: typeof matte === 'string' ? matte : undefined }))
        break
      }
      case 'list': {
        print(await service.listArt())
        break
      }
      case 'select': {
        const id = args.positional[0]
        if (!id) throw new ArtDashError('CLI', 'select requires a content id')
        await service.setActive(id)
        print({ displayed: id })
        break
      }
      case 'delete': {
        if (args.positional.length === 0) throw new ArtDashError('CLI', 'delete requires at least one content id')
        print(await service.deleteArt(args.positional, { force: args.flags.has('force') }))
        break
      }
      case 'artmode': {
        const value = args.positional[0]
        if (value !== 'on' && value !== 'off') throw new ArtDashError('CLI', 'artmode requires "on" or "off"')
        await service.setArtMode(value === 'on')
        print({ art_mode: value })
        break
      }
      case 'wake': {
        await service.wake()
        print({ awake: true })
        break
      }
      default:
        console.error(`Unknown command: ${args.command}\n`)
        console.log(USAGE)
        process.exit(1)
    }
  } finally {
    service.close()
  }
}

main().catch((err) => {
  const e = toArtDashError(err)
  console.error(`error [${e.code}]: ${e.message}`)
  if (e.hint) console.error(`hint: ${e.hint}`)
  process.exit(1)
})
