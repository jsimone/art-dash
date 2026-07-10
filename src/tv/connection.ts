import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { TVNotPairedError, TVTimeoutError, TVUnreachableError } from '../errors.js'
import { channelUrl, parseChannelMessage, type InboundChannelMessage } from './protocol.js'

export interface TVChannelOptions {
  host: string
  endpoint: string
  appName: string
  token?: string
  /** Resolve connect() on this channel event. Art channel readies with ms.channel.ready. */
  readyEvent: 'ms.channel.ready' | 'ms.channel.connect'
  connectTimeoutMs?: number
  /** Close the socket after this long with no activity. 0 disables. */
  idleCloseMs?: number
  /** Test hook: full ws URL override (mock TV runs plain ws on an ephemeral port). */
  urlOverride?: string
}

interface TVChannelEvents {
  message: [InboundChannelMessage]
  token: [string]
  close: []
}

/**
 * One websocket channel to the TV (art or remote). Connect-per-operation with
 * a short idle keep-open window: `ensureConnected()` reuses a live socket or
 * dials a new one; an idle timer closes it so we don't hold connections to a
 * TV that sleeps and silently drops them.
 */
export class TVChannelConnection extends EventEmitter<TVChannelEvents> {
  private ws?: WebSocket
  private connecting?: Promise<void>
  private idleTimer?: NodeJS.Timeout

  constructor(private readonly opts: TVChannelOptions) {
    super()
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  async ensureConnected(timeoutMs?: number): Promise<void> {
    if (this.isOpen) {
      this.touch()
      return
    }
    if (!this.connecting) {
      this.connecting = this.dial(timeoutMs).finally(() => {
        this.connecting = undefined
      })
    }
    return this.connecting
  }

  private dial(timeoutMs?: number): Promise<void> {
    const connectTimeout = timeoutMs ?? this.opts.connectTimeoutMs ?? 10_000
    const url = this.opts.urlOverride ?? channelUrl(this.opts.host, this.opts.endpoint, this.opts.appName, this.opts.token)
    // The TV serves a self-signed certificate; this API is LAN-only.
    const ws = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: connectTimeout })
    this.ws = ws

    return new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          ws.terminate()
          reject(new TVTimeoutError(`${this.opts.endpoint} channel ready (is the pairing prompt waiting on the TV?)`, connectTimeout))
        }
      }, connectTimeout)

      ws.on('message', (raw) => {
        this.touch()
        const msg = parseChannelMessage(raw.toString())
        if (!msg) return
        if (msg.event === 'ms.channel.connect') {
          const token = (msg.data as { token?: string } | undefined)?.token
          if (token) this.emit('token', token)
        }
        if (msg.event === 'ms.channel.unauthorized' && !settled) {
          settled = true
          clearTimeout(timer)
          ws.terminate()
          reject(new TVNotPairedError('the TV denied or revoked authorization'))
          return
        }
        if (msg.event === this.opts.readyEvent && !settled) {
          settled = true
          clearTimeout(timer)
          resolve()
        }
        this.emit('message', msg)
      })

      ws.on('error', (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new TVUnreachableError(this.opts.host, err.message))
        }
      })

      ws.on('close', () => {
        this.clearIdle()
        this.ws = undefined
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new TVNotPairedError('connection closed before the channel was ready'))
        }
        this.emit('close')
      })

      ws.on('open', () => this.touch())
    })
  }

  send(payload: object): void {
    if (!this.isOpen || !this.ws) {
      throw new TVUnreachableError(this.opts.host, 'channel is not connected')
    }
    this.touch()
    this.ws.send(JSON.stringify(payload))
  }

  private touch(): void {
    this.clearIdle()
    const idle = this.opts.idleCloseMs ?? 30_000
    if (idle > 0) {
      this.idleTimer = setTimeout(() => this.close(), idle)
      this.idleTimer.unref()
    }
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
  }

  close(): void {
    this.clearIdle()
    if (this.ws) {
      const ws = this.ws
      this.ws = undefined
      try {
        ws.close()
      } catch {
        ws.terminate()
      }
    }
  }
}
