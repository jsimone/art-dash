import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadAllConfigs, loadConfig } from '../src/config.js'
import { ConfigError } from '../src/errors.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'artdash-config-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeConfig(content: object): string {
  const file = join(dir, 'config.json')
  writeFileSync(file, JSON.stringify(content))
  return file
}

describe('multi-TV config', () => {
  const twoTvs = {
    defaultTv: 'kitchen',
    tvs: {
      kitchen: { ip: '192.0.2.21', mac: 'AA:BB:CC:DD:EE:01', appName: 'art-dash-kitchen' },
      livingroom: { ip: '192.0.2.22' },
    },
  }

  it('parses named TVs with per-TV fields and defaults', () => {
    const multi = loadAllConfigs({ configFile: writeConfig(twoTvs) })
    expect(Object.keys(multi.tvs).sort()).toEqual(['kitchen', 'livingroom'])
    expect(multi.defaultTv).toBe('kitchen')
    expect(multi.tvs['kitchen']).toMatchObject({
      tvName: 'kitchen',
      tvIp: '192.0.2.21',
      tvMac: 'AA:BB:CC:DD:EE:01',
      appName: 'art-dash-kitchen',
    })
    expect(multi.tvs['livingroom']).toMatchObject({ tvIp: '192.0.2.22', appName: 'art-dash' })
  })

  it('gives each TV its own default state file', () => {
    const multi = loadAllConfigs({ configFile: writeConfig(twoTvs) })
    expect(multi.tvs['kitchen']!.stateFile).toMatch(/state\.kitchen\.json$/)
    expect(multi.tvs['livingroom']!.stateFile).toMatch(/state\.livingroom\.json$/)
    expect(multi.tvs['kitchen']!.stateFile).not.toBe(multi.tvs['livingroom']!.stateFile)
  })

  it('loadConfig picks the default TV, or the one named by the tv override', () => {
    const configFile = writeConfig(twoTvs)
    expect(loadConfig({ configFile }).tvName).toBe('kitchen')
    expect(loadConfig({ configFile, tv: 'livingroom' }).tvName).toBe('livingroom')
  })

  it('falls back to the first TV when defaultTv is omitted', () => {
    const configFile = writeConfig({ tvs: { livingroom: { ip: '192.0.2.22' } } })
    expect(loadConfig({ configFile }).tvName).toBe('livingroom')
  })

  it('rejects an unknown tv name, listing the configured ones', () => {
    const configFile = writeConfig(twoTvs)
    expect(() => loadConfig({ configFile, tv: 'garage' })).toThrowError(ConfigError)
    expect(() => loadConfig({ configFile, tv: 'garage' })).toThrowError(/garage.*kitchen, livingroom/)
  })

  it('rejects a defaultTv that names no configured TV', () => {
    const configFile = writeConfig({ defaultTv: 'garage', tvs: { kitchen: { ip: '1.2.3.4' } } })
    expect(() => loadAllConfigs({ configFile })).toThrowError(ConfigError)
  })

  it('applies ip override to the selected TV only', () => {
    const configFile = writeConfig(twoTvs)
    const multi = loadAllConfigs({ configFile, tv: 'livingroom', tvIp: '10.0.0.9' })
    expect(multi.tvs['livingroom']!.tvIp).toBe('10.0.0.9')
    expect(multi.tvs['kitchen']!.tvIp).toBe('192.0.2.21')
  })
})

describe('legacy single-TV config', () => {
  it('maps the flat form to a TV named "default" keeping the legacy state file', () => {
    const configFile = writeConfig({ tvIp: '192.168.1.50', tvMac: 'AA:BB:CC:DD:EE:FF', appName: 'my-app' })
    const multi = loadAllConfigs({ configFile })
    expect(multi.defaultTv).toBe('default')
    expect(multi.tvs['default']).toMatchObject({
      tvName: 'default',
      tvIp: '192.168.1.50',
      tvMac: 'AA:BB:CC:DD:EE:FF',
      appName: 'my-app',
    })
    expect(multi.tvs['default']!.stateFile).toMatch(/state\.json$/)
  })

  it('errors when no TV is configured at all', () => {
    expect(() => loadAllConfigs({ configFile: join(dir, 'missing.json') })).toThrowError(ConfigError)
  })
})
