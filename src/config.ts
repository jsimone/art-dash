import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ConfigError } from './errors.js'

export interface Config {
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

const fileSchema = z.object({
  tvIp: z.string().optional(),
  tvMac: z.string().optional(),
  stateFile: z.string().optional(),
  appName: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
})

export type ConfigOverrides = Partial<Config> & { configFile?: string }

export const DEFAULT_CONFIG_DIR = join(homedir(), '.art-dash')

/**
 * Resolution order: explicit overrides (CLI flags) → env vars → config file → defaults.
 */
export function loadConfig(overrides: ConfigOverrides = {}): Config {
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

  const tvIp = overrides.tvIp ?? process.env['ARTDASH_TV_IP'] ?? fromFile.tvIp
  if (!tvIp) {
    throw new ConfigError('TV IP address is not configured')
  }

  return {
    tvIp,
    tvMac: overrides.tvMac ?? process.env['ARTDASH_TV_MAC'] ?? fromFile.tvMac,
    stateFile:
      overrides.stateFile ?? process.env['ARTDASH_STATE_FILE'] ?? fromFile.stateFile ?? join(DEFAULT_CONFIG_DIR, 'state.json'),
    appName: overrides.appName ?? process.env['ARTDASH_APP_NAME'] ?? fromFile.appName ?? 'art-dash',
    timeoutMs:
      overrides.timeoutMs ??
      (process.env['ARTDASH_TIMEOUT_MS'] ? Number(process.env['ARTDASH_TIMEOUT_MS']) : undefined) ??
      fromFile.timeoutMs ??
      10_000,
  }
}
