import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ConfigError } from '../src/errors.js'
import type { Config } from '../src/config.js'
import { serveHttp } from '../src/mcp/server.js'
import { DashboardService } from '../src/service/dashboard.js'
import type { ServiceProvider } from '../src/service/registry.js'
import { StateStore } from '../src/state.js'
import { MockFrameTV } from './mock-tv.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(10_000, 5)])

let dir: string
let tv: MockFrameTV
let service: DashboardService
let httpServer: Awaited<ReturnType<typeof serveHttp>>
let client: Client

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'artdash-mcp-'))
  tv = new MockFrameTV()
  await tv.start()
  const config: Config = { tvName: 'kitchen', tvIp: '127.0.0.1', stateFile: join(dir, 'state.json'), appName: 'test', timeoutMs: 3000 }
  service = new DashboardService(config, new StateStore(config.stateFile), {
    artUrlOverride: tv.artUrl,
    remoteUrlOverride: tv.remoteUrl,
    uploadSpacingMs: 0,
  })
  const provider: ServiceProvider = {
    resolveName: (name?: string) => {
      if (name !== undefined && name !== 'kitchen') throw new ConfigError(`Unknown TV "${name}". Configured TVs: kitchen`)
      return 'kitchen'
    },
    get: (name?: string) => {
      if (name !== undefined && name !== 'kitchen') throw new ConfigError(`Unknown TV "${name}". Configured TVs: kitchen`)
      return service
    },
    list: () => [{ name: 'kitchen', ip: '127.0.0.1', isDefault: true, paired: service.state.get().token !== undefined }],
  }
  httpServer = await serveHttp(provider, { port: 0 })
  const port = (httpServer.address() as AddressInfo).port
  client = new Client({ name: 'test-client', version: '0.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)))
})

afterEach(async () => {
  await client?.close()
  await new Promise<void>((resolve) => httpServer.close(() => resolve()))
  service?.close()
  await tv?.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('MCP server over streamable HTTP', () => {
  it('lists the expected tools', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'art_mode_off',
      'art_mode_on',
      'delete_art',
      'get_status',
      'list_art',
      'list_tvs',
      'push_dashboard',
      'set_active_art',
      'upload_image',
      'wake_tv',
    ])
  })

  it('list_tvs reports configured TVs with the default marked', async () => {
    const result = await client.callTool({ name: 'list_tvs', arguments: {} })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({
      count: 1,
      tvs: [{ name: 'kitchen', ip: '127.0.0.1', isDefault: true }],
    })
  })

  it('tools accept a tv parameter naming a configured TV', async () => {
    const result = await client.callTool({ name: 'get_status', arguments: { tv: 'kitchen' } })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({ reachable: false })
  })

  it('tools reject an unknown tv with a structured CONFIG error', async () => {
    const result = await client.callTool({ name: 'get_status', arguments: { tv: 'garage' } })
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ code: 'CONFIG' })
    expect((result.structuredContent as { message: string }).message).toContain('garage')
  })

  it('push_dashboard uploads, displays, and cleans up via tool calls', async () => {
    const file = join(dir, 'dash.png')
    writeFileSync(file, PNG)

    const first = await client.callTool({ name: 'push_dashboard', arguments: { image_path: file } })
    expect(first.isError).toBeFalsy()
    expect(first.structuredContent).toMatchObject({ content_id: 'MY_F0001', deleted: [] })

    const second = await client.callTool({ name: 'push_dashboard', arguments: { image_path: file } })
    expect(second.structuredContent).toMatchObject({ content_id: 'MY_F0002', deleted: ['MY_F0001'] })

    const list = await client.callTool({ name: 'list_art', arguments: {} })
    expect((list.structuredContent as { items: Array<{ content_id: string }> }).items.map((i) => i.content_id)).toEqual([
      'MY_F0002',
    ])
  })

  it('returns structured errors with code and hint instead of throwing', async () => {
    const result = await client.callTool({ name: 'push_dashboard', arguments: { image_path: join(dir, 'missing.png') } })
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ code: 'TV_UPLOAD' })
  })

  it('get_status reports unreachable rather than failing', async () => {
    const result = await client.callTool({ name: 'get_status', arguments: {} })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({ reachable: false })
  })
})
