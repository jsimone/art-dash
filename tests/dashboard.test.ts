import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../src/config.js'
import { DashboardService } from '../src/service/dashboard.js'
import { StateStore } from '../src/state.js'
import { MockFrameTV, type MockFrameTVOptions } from './mock-tv.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50_000, 3)])

let dir: string
let tv: MockFrameTV
let service: DashboardService

function makeService(tvOpts: MockFrameTVOptions = {}): Promise<DashboardService> {
  return (async () => {
    tv = new MockFrameTV(tvOpts)
    await tv.start()
    const config: Config = {
      tvName: 'test',
      tvIp: '127.0.0.1',
      stateFile: join(dir, 'state.json'),
      appName: 'test',
      timeoutMs: 3000,
    }
    const state = new StateStore(config.stateFile)
    return new DashboardService(config, state, {
      artUrlOverride: tv.artUrl,
      remoteUrlOverride: tv.remoteUrl,
      uploadSpacingMs: 0,
    })
  })()
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'artdash-dash-'))
})

afterEach(async () => {
  service?.close()
  await tv?.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('DashboardService.pushDashboard', () => {
  it('uploads, displays, and returns the content id', async () => {
    service = await makeService()
    const result = await service.pushDashboard(PNG)
    expect(result.contentId).toBe('MY_F0001')
    expect(result.deleted).toEqual([])
    expect(result.warnings).toEqual([])
    expect(tv.requestsNamed('select_image')[0]?.['content_id']).toBe('MY_F0001')
    expect(service.state.get().dashboardContentIds).toEqual(['MY_F0001'])
    expect(service.state.get().lastPushAt).toBeDefined()
  })

  it('deletes previous dashboard images beyond keep', async () => {
    service = await makeService()
    await service.pushDashboard(PNG)
    const second = await service.pushDashboard(PNG)
    expect(second.contentId).toBe('MY_F0002')
    expect(second.deleted).toEqual(['MY_F0001'])
    expect(service.state.get().dashboardContentIds).toEqual(['MY_F0002'])
    expect(tv.contentIds).toEqual(['MY_F0002'])
  })

  it('honors keep > 1', async () => {
    service = await makeService()
    await service.pushDashboard(PNG, { keep: 2 })
    await service.pushDashboard(PNG, { keep: 2 })
    const third = await service.pushDashboard(PNG, { keep: 2 })
    expect(third.deleted).toEqual(['MY_F0001'])
    expect(service.state.get().dashboardContentIds).toEqual(['MY_F0002', 'MY_F0003'])
  })

  it('never deletes untracked (user) images', async () => {
    service = await makeService()
    tv.contentIds.push('USER_ART_1')
    await service.pushDashboard(PNG)
    await service.pushDashboard(PNG)
    expect(tv.contentIds).toContain('USER_ART_1')
  })

  it('keeps ids tracked when cleanup fails, so the next cycle retries', async () => {
    service = await makeService({ failRequests: new Set(['delete_image_list']) })
    await service.pushDashboard(PNG)
    const second = await service.pushDashboard(PNG)
    expect(second.deleted).toEqual([])
    expect(second.warnings.some((w) => w.includes('Cleanup'))).toBe(true)
    // Both stay tracked for a future retry.
    expect(service.state.get().dashboardContentIds).toEqual(['MY_F0001', 'MY_F0002'])
  })

  it('reads images from a file path', async () => {
    service = await makeService()
    const file = join(dir, 'dash.png')
    writeFileSync(file, PNG)
    const result = await service.pushDashboard(file)
    expect(result.contentId).toBe('MY_F0001')
    expect(tv.uploads[0]!.bytes.length).toBe(PNG.length)
  })

  it('persists tracking state before attempting deletion', async () => {
    service = await makeService({ failRequests: new Set(['delete_image_list']) })
    await service.pushDashboard(PNG)
    await service.pushDashboard(PNG)
    // Even with delete failing, a reloaded store sees both ids.
    const reloaded = new StateStore(join(dir, 'state.json'))
    expect(reloaded.get().dashboardContentIds).toEqual(['MY_F0001', 'MY_F0002'])
  })
})

describe('DashboardService.deleteArt', () => {
  it('refuses untracked ids without force', async () => {
    service = await makeService()
    await service.pushDashboard(PNG)
    tv.contentIds.push('USER_ART_1')
    const result = await service.deleteArt(['MY_F0001', 'USER_ART_1'])
    expect(result.deleted).toEqual(['MY_F0001'])
    expect(result.refused).toEqual(['USER_ART_1'])
    expect(tv.contentIds).toContain('USER_ART_1')
  })

  it('deletes untracked ids with force', async () => {
    service = await makeService()
    tv.contentIds.push('USER_ART_1')
    const result = await service.deleteArt(['USER_ART_1'], { force: true })
    expect(result.deleted).toEqual(['USER_ART_1'])
    expect(tv.contentIds).not.toContain('USER_ART_1')
  })
})

describe('DashboardService.listArt / status', () => {
  it('flags tracked items', async () => {
    service = await makeService()
    await service.pushDashboard(PNG)
    tv.contentIds.push('USER_ART_1')
    const items = await service.listArt()
    expect(items.find((i) => i.content_id === 'MY_F0001')?.tracked).toBe(true)
    expect(items.find((i) => i.content_id === 'USER_ART_1')?.tracked).toBe(false)
  })

  it('status never throws when the TV is unreachable', async () => {
    service = await makeService()
    // Point device-info at a dead host by closing the mock and using a bogus IP.
    const report = await service.status()
    // Mock TV has no HTTP device-info endpoint, so this exercises the error path.
    expect(report.reachable).toBe(false)
    expect(report.error?.code).toBe('TV_UNREACHABLE')
    expect(report.paired).toBe(false)
    expect(report.trackedContentIds).toEqual([])
  })
})
