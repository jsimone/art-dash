import { TVChannelConnection } from './connection.js'
import { buildKeyPress, REMOTE_ENDPOINT } from './protocol.js'

export interface RemoteChannelOptions {
  host: string
  appName: string
  token?: string
  onToken?: (token: string) => void
  connectTimeoutMs?: number
  urlOverride?: string
}

/**
 * Remote-control channel: this is where token pairing happens (the first
 * connection triggers an approval prompt on the TV; the reply carries a token
 * to persist) and where key presses like KEY_POWER are sent.
 */
export class RemoteChannel {
  private readonly conn: TVChannelConnection

  constructor(opts: RemoteChannelOptions) {
    this.conn = new TVChannelConnection({
      host: opts.host,
      endpoint: REMOTE_ENDPOINT,
      appName: opts.appName,
      token: opts.token,
      readyEvent: 'ms.channel.connect',
      connectTimeoutMs: opts.connectTimeoutMs,
      urlOverride: opts.urlOverride,
    })
    if (opts.onToken) this.conn.on('token', opts.onToken)
  }

  /**
   * Connect (triggering the on-TV pairing prompt when no valid token is held).
   * Pass a generous timeout for first-time pairing — a human has to hit Allow.
   */
  async connect(timeoutMs?: number): Promise<void> {
    await this.conn.ensureConnected(timeoutMs)
  }

  async sendKey(key: string): Promise<void> {
    await this.conn.ensureConnected()
    this.conn.send(buildKeyPress(key))
  }

  close(): void {
    this.conn.close()
  }
}
