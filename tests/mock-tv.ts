import { once } from 'node:events'
import net from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

interface ArtRequestData {
  request: string
  request_id: string
  [key: string]: unknown
}

export interface ReceivedUpload {
  header: Record<string, unknown>
  bytes: Buffer
}

export interface MockFrameTVOptions {
  /** Emit a token in ms.channel.connect (remote channel pairing). */
  token?: string
  /** Refuse connections as unauthorized. */
  unauthorized?: boolean
  /** Simulate old firmware: no request_id echo on image_added. */
  echoRequestIdOnImageAdded?: boolean
  /** Reported art API version. */
  apiVersion?: string
  /** Requests that should get an error reply, by request name. */
  failRequests?: Set<string>
  /** Like failRequests, but the error omits request_id (legacy firmware behavior). */
  bareErrorRequests?: Set<string>
  /** Suppress replies entirely for these request names (to test timeouts). */
  silentRequests?: Set<string>
}

/**
 * A scripted stand-in for the TV: serves both websocket channels on an
 * ephemeral port (plain ws — the client takes url overrides in tests) and, on
 * `send_image`, opens a real TCP listener, hands out its conn_info, records
 * the framed header + bytes, then emits `image_added`.
 */
export class MockFrameTV {
  private wss?: WebSocketServer
  private port = 0
  private nextContentId = 1
  readonly requests: ArtRequestData[] = []
  readonly uploads: ReceivedUpload[] = []
  contentIds: string[] = []

  constructor(readonly opts: MockFrameTVOptions = {}) {}

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ port: 0 })
    await once(this.wss, 'listening')
    this.port = (this.wss.address() as net.AddressInfo).port
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req.url ?? ''))
  }

  get artUrl(): string {
    return `ws://127.0.0.1:${this.port}/api/v2/channels/com.samsung.art-app?name=dGVzdA==`
  }

  get remoteUrl(): string {
    return `ws://127.0.0.1:${this.port}/api/v2/channels/samsung.remote.control?name=dGVzdA==`
  }

  requestsNamed(name: string): ArtRequestData[] {
    return this.requests.filter((r) => r.request === name)
  }

  private handleConnection(ws: WebSocket, url: string): void {
    if (this.opts.unauthorized) {
      ws.send(JSON.stringify({ event: 'ms.channel.unauthorized' }))
      ws.close()
      return
    }
    if (url.includes('samsung.remote.control')) {
      ws.send(
        JSON.stringify({
          event: 'ms.channel.connect',
          data: this.opts.token ? { token: this.opts.token } : {},
        }),
      )
      return
    }
    // Art channel
    ws.send(JSON.stringify({ event: 'ms.channel.connect', data: {} }))
    ws.send(JSON.stringify({ event: 'ms.channel.ready' }))
    ws.on('message', (raw) => {
      void this.handleArtMessage(ws, raw.toString())
    })
  }

  private async handleArtMessage(ws: WebSocket, raw: string): Promise<void> {
    const envelope = JSON.parse(raw) as { method: string; params: { event: string; data: string } }
    if (envelope.params?.event !== 'art_app_request') return
    const data = JSON.parse(envelope.params.data) as ArtRequestData
    this.requests.push(data)

    if (this.opts.silentRequests?.has(data.request)) return
    if (this.opts.failRequests?.has(data.request)) {
      this.reply(ws, { event: 'error', request_id: data.request_id, error_code: 'mock_failure' })
      return
    }
    if (this.opts.bareErrorRequests?.has(data.request)) {
      this.reply(ws, { event: 'error', error_code: 'mock_failure' })
      return
    }

    switch (data.request) {
      case 'api_version':
      case 'get_api_version':
        this.reply(ws, { event: 'api_version', request_id: data.request_id, version: this.opts.apiVersion ?? '4.3.4.0' })
        break
      case 'get_artmode_status':
        this.reply(ws, { event: 'artmode_status', request_id: data.request_id, value: 'on' })
        break
      case 'set_artmode_status':
        this.reply(ws, { event: 'artmode_status', request_id: data.request_id, value: data['value'] })
        break
      case 'get_content_list':
        this.reply(ws, {
          event: 'content_list',
          request_id: data.request_id,
          content_list: JSON.stringify(this.contentIds.map((id) => ({ content_id: id, category_id: 'MY-C0002' }))),
        })
        break
      case 'get_current_artwork':
        this.reply(ws, {
          event: 'current_artwork',
          request_id: data.request_id,
          content_id: this.contentIds[this.contentIds.length - 1] ?? 'SAM-DEFAULT',
        })
        break
      case 'select_image':
        this.reply(ws, { event: 'image_selected', request_id: data.request_id, content_id: data['content_id'] })
        break
      case 'delete_image_list': {
        const list = data['content_id_list'] as Array<{ content_id: string }>
        const ids = list.map((e) => e.content_id)
        this.contentIds = this.contentIds.filter((id) => !ids.includes(id))
        this.reply(ws, { event: 'delete_image_list', request_id: data.request_id })
        break
      }
      case 'send_image':
        await this.handleSendImage(ws, data)
        break
      default:
        this.reply(ws, { event: 'error', request_id: data.request_id, error_code: 'unknown_request' })
    }
  }

  private async handleSendImage(ws: WebSocket, data: ArtRequestData): Promise<void> {
    const fileSize = data['file_size'] as number
    const server = net.createServer((socket) => {
      const chunks: Buffer[] = []
      socket.on('data', (chunk) => chunks.push(chunk))
      socket.on('end', () => {
        const all = Buffer.concat(chunks)
        const headerLen = all.readUInt32BE(0)
        const header = JSON.parse(all.subarray(4, 4 + headerLen).toString('utf8')) as Record<string, unknown>
        const bytes = all.subarray(4 + headerLen)
        this.uploads.push({ header, bytes })
        socket.end()
        server.close()

        if (bytes.length !== fileSize) {
          this.reply(ws, { event: 'error', request_id: data.request_id, error_code: 'size_mismatch' })
          return
        }
        const contentId = `MY_F${String(this.nextContentId++).padStart(4, '0')}`
        this.contentIds.push(contentId)
        const added: Record<string, unknown> = { event: 'image_added', content_id: contentId }
        if (this.opts.echoRequestIdOnImageAdded) added['request_id'] = data.request_id
        this.reply(ws, added)
      })
    })
    server.listen(0)
    await once(server, 'listening')
    const port = (server.address() as net.AddressInfo).port
    this.reply(ws, {
      event: 'ready_to_use',
      request_id: data.request_id,
      conn_info: JSON.stringify({ ip: '127.0.0.1', port, key: 'mock-sec-key', secured: false }),
    })
  }

  private reply(ws: WebSocket, d2d: Record<string, unknown>): void {
    ws.send(JSON.stringify({ event: 'd2d_service_message', data: JSON.stringify(d2d) }))
  }

  async stop(): Promise<void> {
    if (!this.wss) return
    for (const client of this.wss.clients) client.terminate()
    await new Promise<void>((resolve) => this.wss!.close(() => resolve()))
  }
}
