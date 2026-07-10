import { readFileSync } from 'node:fs'
import type { Config } from '../config.js'
import { toArtDashError, TVUploadError } from '../errors.js'
import type { StateStore } from '../state.js'
import { FrameTVClient } from '../tv/client.js'
import type { ArtItem } from '../tv/protocol.js'

export interface PushResult {
  contentId: string
  deleted: string[]
  warnings: string[]
}

export interface StatusReport {
  reachable: boolean
  model?: string
  name?: string
  powerState?: string
  frameTvSupport?: boolean
  paired: boolean
  artModeOn?: boolean
  currentArt?: string | null
  trackedContentIds: string[]
  lastPushAt?: string
  error?: { code: string; message: string; hint?: string }
}

export interface DashboardServiceOptions {
  /** Test hooks passed through to FrameTVClient. */
  artUrlOverride?: string
  remoteUrlOverride?: string
  uploadSpacingMs?: number
}

/**
 * The orchestration layer both the CLI and MCP server drive. Owns the TV
 * client, config, and state; implements the push→display→cleanup cycle with
 * the invariant that cleanup only ever deletes images this tool uploaded.
 */
export class DashboardService {
  readonly client: FrameTVClient

  constructor(
    readonly config: Config,
    readonly state: StateStore,
    opts: DashboardServiceOptions = {},
  ) {
    this.client = new FrameTVClient({
      host: config.tvIp,
      mac: config.tvMac,
      appName: config.appName,
      timeoutMs: config.timeoutMs,
      token: state.get().token,
      apiVersion: state.get().apiVersion,
      onToken: (token) => state.update({ token }),
      artUrlOverride: opts.artUrlOverride,
      remoteUrlOverride: opts.remoteUrlOverride,
      uploadSpacingMs: opts.uploadSpacingMs,
    })
  }

  /**
   * The core primitive: upload the image, display it, then delete previous
   * dashboard images beyond `keep` newest. Tracking state persists before any
   * deletion so a crash can never orphan an image.
   */
  async pushDashboard(image: Buffer | string, opts: { matte?: string; keep?: number } = {}): Promise<PushResult> {
    const warnings: string[] = []
    const data = typeof image === 'string' ? readImageFile(image) : image
    const keep = Math.max(1, opts.keep ?? 1)

    const contentId = await this.client.uploadImage(data, { matte: opts.matte })

    // Cache the detected API version for future runs.
    const apiVersion = await this.client.getApiVersion().catch(() => undefined)

    const tracked = [...this.state.get().dashboardContentIds.filter((id) => id !== contentId), contentId]
    this.state.update({
      dashboardContentIds: tracked,
      lastPushAt: new Date().toISOString(),
      ...(apiVersion ? { apiVersion } : {}),
    })

    try {
      await this.client.selectImage(contentId, { show: true })
    } catch (err) {
      warnings.push(`Uploaded but could not set active: ${toArtDashError(err).message}`)
    }

    const toDelete = tracked.slice(0, Math.max(0, tracked.length - keep))
    const deleted = await this.deleteTracked(toDelete, warnings)

    return { contentId, deleted, warnings }
  }

  private async deleteTracked(ids: string[], warnings: string[]): Promise<string[]> {
    if (ids.length === 0) return []
    try {
      await this.client.deleteImages(ids)
      this.state.update({
        dashboardContentIds: this.state.get().dashboardContentIds.filter((id) => !ids.includes(id)),
      })
      return ids
    } catch (err) {
      // Keep the ids tracked; the next push cycle retries the cleanup.
      warnings.push(`Cleanup of ${ids.join(', ')} failed (will retry next push): ${toArtDashError(err).message}`)
      return []
    }
  }

  async uploadOnly(image: Buffer | string, opts: { matte?: string } = {}): Promise<{ contentId: string }> {
    const data = typeof image === 'string' ? readImageFile(image) : image
    const contentId = await this.client.uploadImage(data, { matte: opts.matte })
    this.state.update({
      dashboardContentIds: [...this.state.get().dashboardContentIds.filter((id) => id !== contentId), contentId],
      lastPushAt: new Date().toISOString(),
    })
    return { contentId }
  }

  async listArt(category?: string): Promise<Array<ArtItem & { tracked: boolean }>> {
    const items = await this.client.listArt(category)
    const tracked = new Set(this.state.get().dashboardContentIds)
    return items.map((item) => ({ ...item, tracked: tracked.has(item.content_id) }))
  }

  async setActive(contentId: string): Promise<void> {
    await this.client.selectImage(contentId, { show: true })
  }

  /**
   * Delete art. Refuses ids this tool didn't upload unless `force` — the
   * tracked-only guard is what makes 288 pushes/day safe around personal art.
   */
  async deleteArt(ids: string[], opts: { force?: boolean } = {}): Promise<{ deleted: string[]; refused: string[] }> {
    const tracked = new Set(this.state.get().dashboardContentIds)
    const refused = opts.force ? [] : ids.filter((id) => !tracked.has(id))
    const allowed = ids.filter((id) => !refused.includes(id))
    if (allowed.length > 0) {
      await this.client.deleteImages(allowed)
      this.state.update({
        dashboardContentIds: this.state.get().dashboardContentIds.filter((id) => !allowed.includes(id)),
      })
    }
    return { deleted: allowed, refused }
  }

  async setArtMode(on: boolean): Promise<void> {
    await this.client.setArtMode(on)
  }

  async pair(opts: { timeoutMs?: number } = {}): Promise<{ paired: boolean }> {
    await this.client.pair(opts)
    return { paired: this.state.get().token !== undefined }
  }

  async wake(): Promise<void> {
    await this.client.wake()
  }

  /** Best-effort status; never throws so agents can always poll it. */
  async status(): Promise<StatusReport> {
    const s = this.state.get()
    const report: StatusReport = {
      reachable: false,
      paired: s.token !== undefined,
      trackedContentIds: s.dashboardContentIds,
      lastPushAt: s.lastPushAt,
    }
    try {
      const info = await this.client.getDeviceInfo()
      report.reachable = true
      report.model = info.modelName ?? info.model
      report.name = info.name
      report.powerState = info.powerState
      report.frameTvSupport = info.frameTvSupport
    } catch (err) {
      const e = toArtDashError(err)
      report.error = { code: e.code, message: e.message, hint: e.hint }
      return report
    }
    try {
      report.artModeOn = await this.client.getArtModeStatus()
      report.currentArt = (await this.client.getCurrentArt())?.contentId ?? null
    } catch (err) {
      const e = toArtDashError(err)
      report.error = { code: e.code, message: e.message, hint: e.hint }
    }
    return report
  }

  close(): void {
    this.client.close()
  }
}

function readImageFile(path: string): Buffer {
  try {
    return readFileSync(path)
  } catch (err) {
    throw new TVUploadError(`could not read image file ${path}: ${(err as Error).message}`)
  }
}
