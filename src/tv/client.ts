import { ArtChannel } from './art-channel.js'
import { TVChannelConnection } from './connection.js'
import { getDeviceInfo, type DeviceInfo } from './device-info.js'
import {
  apiVariantFromVersion,
  ART_ENDPOINT,
  buildContentList,
  buildDeleteImageList,
  buildGetApiVersion,
  buildGetArtmodeStatus,
  buildGetCurrentArtwork,
  buildGetMatteList,
  buildSelectImage,
  buildSendImage,
  buildSetArtmodeStatus,
  parseContentList,
  parseUploadConnInfo,
  sniffImageType,
  type ApiVariant,
  type ArtItem,
} from './protocol.js'
import { RemoteChannel } from './remote-channel.js'
import { uploadImageData } from './upload-socket.js'
import { wakeAndWait } from './wol.js'
import { ArtDashError, TVProtocolError, TVUploadError } from '../errors.js'

export interface FrameTVClientOptions {
  host: string
  mac?: string
  token?: string
  onToken?: (token: string) => void
  appName?: string
  /** Cached art API version (skips detection round-trip). */
  apiVersion?: string
  timeoutMs?: number
  /** Test hooks: point the channels at a mock TV. */
  artUrlOverride?: string
  remoteUrlOverride?: string
  /** Minimum gap between consecutive uploads; the TV mishandles rapid-fire uploads. */
  uploadSpacingMs?: number
}

export interface UploadImageOptions {
  fileType?: 'png' | 'jpg'
  matte?: string
  portraitMatte?: string
  date?: Date
}

/**
 * Typed client for a Samsung Frame TV's local websocket API: the art channel
 * (uploads, selection, deletion, art mode) and the remote channel (pairing,
 * key presses), plus device-info probing and Wake-on-LAN.
 */
export class FrameTVClient {
  private readonly opts: FrameTVClientOptions
  private readonly artConn: TVChannelConnection
  private readonly art: ArtChannel
  private remote?: RemoteChannel
  private apiVersion?: string
  private lastUploadAt = 0
  /** Serializes art operations; the TV gets confused by concurrent requests. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(opts: FrameTVClientOptions) {
    this.opts = opts
    this.apiVersion = opts.apiVersion
    this.artConn = new TVChannelConnection({
      host: opts.host,
      endpoint: ART_ENDPOINT,
      appName: opts.appName ?? 'art-dash',
      token: opts.token,
      readyEvent: 'ms.channel.ready',
      connectTimeoutMs: opts.timeoutMs,
      urlOverride: opts.artUrlOverride,
    })
    if (opts.onToken) this.artConn.on('token', opts.onToken)
    this.art = new ArtChannel(this.artConn, opts.timeoutMs)
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  private getRemote(): RemoteChannel {
    if (!this.remote) {
      this.remote = new RemoteChannel({
        host: this.opts.host,
        appName: this.opts.appName ?? 'art-dash',
        token: this.opts.token,
        onToken: this.opts.onToken,
        urlOverride: this.opts.remoteUrlOverride,
      })
    }
    return this.remote
  }

  getDeviceInfo(): Promise<DeviceInfo> {
    return getDeviceInfo(this.opts.host)
  }

  /**
   * First-time pairing: connect the remote channel with a long timeout so the
   * user can approve the prompt on the TV. The token arrives via onToken.
   */
  async pair(opts: { timeoutMs?: number } = {}): Promise<void> {
    await this.getRemote().connect(opts.timeoutMs ?? 60_000)
  }

  async getApiVersion(): Promise<string> {
    if (this.apiVersion) return this.apiVersion
    return this.serialize(async () => {
      if (this.apiVersion) return this.apiVersion
      let reply
      try {
        reply = await this.art.request(buildGetApiVersion('modern'))
      } catch (err) {
        if (!(err instanceof TVProtocolError)) throw err
        reply = await this.art.request(buildGetApiVersion('legacy'))
      }
      const version = typeof reply['version'] === 'string' ? reply['version'] : ''
      this.apiVersion = version || '4.0.0.0'
      return this.apiVersion
    })
  }

  private async variant(): Promise<ApiVariant> {
    return apiVariantFromVersion(await this.getApiVersion())
  }

  async getArtModeStatus(): Promise<boolean> {
    const reply = await this.serialize(() => this.art.request(buildGetArtmodeStatus()))
    return reply['value'] === 'on'
  }

  async setArtMode(on: boolean): Promise<void> {
    await this.serialize(() => this.art.request(buildSetArtmodeStatus(on)))
  }

  async listArt(category?: string): Promise<ArtItem[]> {
    const reply = await this.serialize(() => this.art.request(buildContentList(category)))
    return parseContentList(reply)
  }

  async getCurrentArt(): Promise<{ contentId: string } | null> {
    try {
      const reply = await this.serialize(() => this.art.request(buildGetCurrentArtwork()))
      const id = reply['content_id']
      return typeof id === 'string' ? { contentId: id } : null
    } catch (err) {
      if (err instanceof TVProtocolError) return null
      throw err
    }
  }

  async getMatteList(): Promise<unknown> {
    const reply = await this.serialize(() => this.art.request(buildGetMatteList()))
    return { matteTypes: reply['matte_type_list'], matteColors: reply['matte_color_list'] }
  }

  /**
   * Upload an image and return the TV-assigned content id (e.g. "MY_F0012").
   * Three-step dance: `send_image` → connect to the data socket the TV opens
   * and stream bytes → wait for the `image_added` event.
   */
  async uploadImage(data: Buffer, opts: UploadImageOptions = {}): Promise<string> {
    const fileType = opts.fileType ?? sniffImageType(data)
    if (!fileType) {
      throw new TVUploadError('image is not a valid PNG or JPEG (magic bytes not recognized)')
    }
    if (data.length === 0) throw new TVUploadError('image is empty')

    return this.serialize(async () => {
      // Enforce spacing between uploads; rapid-fire uploads fail on real TVs.
      const spacing = this.opts.uploadSpacingMs ?? 1_500
      const wait = this.lastUploadAt + spacing - Date.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      this.lastUploadAt = Date.now()

      const built = buildSendImage({
        fileType,
        fileSize: data.length,
        matte: opts.matte,
        portraitMatte: opts.portraitMatte,
        date: opts.date,
      })
      // Listen for image_added before the upload so the event can't be missed.
      const cancelAdded = new AbortController()
      const added = this.art.waitForEvent('image_added', 40_000, { signal: cancelAdded.signal })
      added.catch(() => undefined) // avoid unhandled rejection if we fail earlier
      try {
        const ready = await this.art.request(built, { timeoutMs: 30_000, matchEvents: ['ready_to_use'] })

        const connInfo = parseUploadConnInfo(ready)
        if (!connInfo) {
          throw new TVUploadError(`TV's ${String(ready.event)} reply did not include usable conn_info`)
        }
        await uploadImageData(
          connInfo,
          {
            fileName: `dashboard.${fileType}`,
            fileType,
            fileLength: data.length,
            secKey: connInfo.key,
          },
          data,
        )

        const addedMsg = await added
        const contentId = addedMsg['content_id']
        if (typeof contentId !== 'string') {
          throw new TVUploadError('TV reported image_added without a content_id')
        }
        return contentId
      } finally {
        // A failed upload must not leave its image_added waiter behind: it
        // would keep matching image_added (and error) events until its 40s
        // timeout, stealing them from the next upload and failing that one too.
        cancelAdded.abort()
      }
    })
  }

  async selectImage(contentId: string, opts: { show?: boolean; category?: string } = {}): Promise<void> {
    const variant = await this.variant()
    await this.serialize(() => this.art.request(buildSelectImage(variant, contentId, opts)))
  }

  async deleteImages(contentIds: string[]): Promise<void> {
    if (contentIds.length === 0) return
    await this.serialize(() => this.art.request(buildDeleteImageList(contentIds)))
  }

  async sendKey(key: string): Promise<void> {
    await this.getRemote().sendKey(key)
  }

  async wake(): Promise<void> {
    if (!this.opts.mac) {
      throw new ArtDashError('NO_MAC', 'TV MAC address is not configured', 'Set ARTDASH_TV_MAC to enable Wake-on-LAN')
    }
    await wakeAndWait(this.opts.host, this.opts.mac)
  }

  close(): void {
    this.artConn.close()
    this.remote?.close()
  }
}
