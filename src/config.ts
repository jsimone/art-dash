import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ConfigError } from './errors.js'

export interface Config {
  /** Name of this TV in the config (e.g. "kitchen"); "default" in single-TV setups. */
  tvName: string
  /** TV IP address or hostname on the local network. */
  tvIp: string
  /** TV MAC address, used only for Wake-on-LAN. */
  tvMac?: string
  /** Path of the JSON state file (token + tracked content ids). */
  stateFile: string
  /** Name shown on the TV's permission prompt during pairing. */
  appName: string
  /** Default timeout for TV requests, ms. */
  timeoutMs: number
}

/** Every configured TV plus which one is the default target. */
export interface MultiConfig {
  tvs: Record<string, Config>
  defaultTv: string
}

const tvEntrySchema = z.object({
  ip: z.string(),
  mac: z.string().optional(),
  appName: z.string().optional(),
  stateFile: z.string().optional(),
})

const fileSchema = z.object({
  /** Multi-TV form: named TVs, each with its own address and pairing state. */
  tvs: z.record(z.string(), tvEntrySchema).optional(),
  defaultTv: z.string().optional(),
  /** Single-TV form, kept for backwards compatibility. */
  tvIp: z.string().optional(),
  tvMac: z.string().optional(),
  stateFile: z.string().optional(),
  /** Top-level appName doubles as the fallback for TVs without their own. */
  appName: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
})

export type ConfigOverrides = Partial<Omit<Config, 'tvName'>> & {
  configFile?: string
  /** Select which configured TV to target (defaults to the file's defaultTv, then the first entry). */
  tv?: string
}

export const DEFAULT_CONFIG_DIR = join(homedir(), '.art-dash')

/** TV name used when the config declares a single TV without naming it. */
export const SINGLE_TV_NAME = 'default'

/**
 * Load every configured TV. Resolution order within a field:
 * explicit overrides (CLI flags) → env vars → config file → defaults.
 * In the multi-TV form, ip/mac/stateFile overrides apply to the selected TV only.
 */
export function loadAllConfigs(overrides: ConfigOverrides = {}): MultiConfig {
  const configFile = overrides.configFile ?? process.env['ARTDASH_CONFIG'] ?? join(DEFAULT_CONFIG_DIR, 'config.json')

  let fromFile: z.infer<typeof fileSchema> = {}
  try {
    const raw = readFileSync(configFile, 'utf8')
    const parsed = fileSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      throw new ConfigError(`Invalid config file ${configFile}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    }
    fromFile = parsed.data
  } catch (err) {
    if (err instanceof ConfigError) throw err
    // Missing or unreadable file is fine; anything else (bad JSON) should surface.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ConfigError(`Could not read config file ${configFile}: ${(err as Error).message}`)
    }
  }

  const timeoutMs =
    overrides.timeoutMs ??
    (process.env['ARTDASH_TIMEOUT_MS'] ? Number(process.env['ARTDASH_TIMEOUT_MS']) : undefined) ??
    fromFile.timeoutMs ??
    10_000
  const appNameFor = (entry?: { appName?: string }): string =>
    overrides.appName ?? process.env['ARTDASH_APP_NAME'] ?? entry?.appName ?? fromFile.appName ?? 'art-dash'

  const tvs: Record<string, Config> = {}
  if (fromFile.tvs && Object.keys(fromFile.tvs).length > 0) {
    for (const [name, entry] of Object.entries(fromFile.tvs)) {
      tvs[name] = {
        tvName: name,
        tvIp: entry.ip,
        tvMac: entry.mac,
        appName: appNameFor(entry),
        stateFile: entry.stateFile ?? join(DEFAULT_CONFIG_DIR, `state.${name}.json`),
        timeoutMs,
      }
    }
  } else {
    const tvIp = overrides.tvIp ?? process.env['ARTDASH_TV_IP'] ?? fromFile.tvIp
    if (!tvIp) {
      throw new ConfigError('No TVs configured (set "tvs" in the config file, or tvIp / ARTDASH_TV_IP)')
    }
    tvs[SINGLE_TV_NAME] = {
      tvName: SINGLE_TV_NAME,
      tvIp,
      tvMac: overrides.tvMac ?? process.env['ARTDASH_TV_MAC'] ?? fromFile.tvMac,
      appName: appNameFor(),
      stateFile:
        overrides.stateFile ?? process.env['ARTDASH_STATE_FILE'] ?? fromFile.stateFile ?? join(DEFAULT_CONFIG_DIR, 'state.json'),
      timeoutMs,
    }
  }

  const defaultTv = overrides.tv ?? fromFile.defaultTv ?? Object.keys(tvs)[0]!
  const selected = tvs[defaultTv]
  if (!selected) {
    throw new ConfigError(`Unknown TV "${defaultTv}". Configured TVs: ${Object.keys(tvs).join(', ')}`)
  }

  // In the multi-TV form, per-TV overrides land on the selected TV.
  if (fromFile.tvs) {
    if (overrides.tvIp ?? process.env['ARTDASH_TV_IP']) selected.tvIp = overrides.tvIp ?? process.env['ARTDASH_TV_IP']!
    if (overrides.tvMac ?? process.env['ARTDASH_TV_MAC']) selected.tvMac = overrides.tvMac ?? process.env['ARTDASH_TV_MAC']
    if (overrides.stateFile ?? process.env['ARTDASH_STATE_FILE'])
      selected.stateFile = overrides.stateFile ?? process.env['ARTDASH_STATE_FILE']!
  }

  return { tvs, defaultTv }
}

/** Load the config for a single TV: the one named by `overrides.tv`, else the default. */
export function loadConfig(overrides: ConfigOverrides = {}): Config {
  const multi = loadAllConfigs(overrides)
  return multi.tvs[multi.defaultTv]!
}
