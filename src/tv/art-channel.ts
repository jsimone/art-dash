import { TVProtocolError, TVTimeoutError } from '../errors.js'
import type { TVChannelConnection } from './connection.js'
import { parseD2dData, type BuiltArtRequest, type D2dMessage } from './protocol.js'

interface Pending {
  requestId?: string
  /** Events that resolve this waiter when request_id is absent from the TV's reply. */
  events: string[]
  resolve: (msg: D2dMessage) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Request/response correlation over the art channel. The TV replies to
 * `art_app_request`s with `d2d_service_message` events; replies usually echo
 * `request_id`, but some firmware emits bare events (e.g. `image_added`), so
 * waiters can also match on expected event names.
 */
export class ArtChannel {
  private pending = new Set<Pending>()

  constructor(
    private readonly conn: TVChannelConnection,
    private readonly defaultTimeoutMs = 10_000,
  ) {
    conn.on('message', (msg) => {
      if (msg.event !== 'd2d_service_message') return
      const d2d = parseD2dData(msg.data)
      if (d2d) this.dispatch(d2d)
    })
    conn.on('close', () => {
      for (const p of this.pending) {
        clearTimeout(p.timer)
        p.reject(new TVProtocolError('art channel closed while waiting for a response'))
      }
      this.pending.clear()
    })
  }

  private dispatch(d2d: D2dMessage): void {
    for (const p of this.pending) {
      const idMatch = p.requestId !== undefined && d2d.request_id === p.requestId
      const eventMatch = p.events.includes(d2d.event)
      if (!idMatch && !eventMatch) continue
      this.pending.delete(p)
      clearTimeout(p.timer)
      if (d2d.event === 'error') {
        p.reject(new TVProtocolError(`TV returned an error for the request`, d2d))
      } else {
        p.resolve(d2d)
      }
      return
    }
  }

  /**
   * Send a built request and await the correlated d2d reply.
   * `matchEvents` adds event-name fallbacks for firmware that doesn't echo request_id.
   */
  async request(
    built: BuiltArtRequest,
    opts: { timeoutMs?: number; matchEvents?: string[] } = {},
  ): Promise<D2dMessage> {
    await this.conn.ensureConnected()
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs
    const promise = this.wait({ requestId: built.requestId, events: opts.matchEvents ?? [], timeoutMs, what: describe(built) })
    this.conn.send(built.envelope)
    return promise
  }

  /** Wait for a bare event (e.g. `image_added` after the upload socket closes). */
  waitForEvent(event: string, timeoutMs: number): Promise<D2dMessage> {
    return this.wait({ events: [event], timeoutMs, what: `event "${event}"` })
  }

  private wait(opts: { requestId?: string; events: string[]; timeoutMs: number; what: string }): Promise<D2dMessage> {
    return new Promise<D2dMessage>((resolve, reject) => {
      const entry: Pending = {
        requestId: opts.requestId,
        events: [...opts.events, 'error'],
        resolve,
        reject,
        timer: setTimeout(() => {
          this.pending.delete(entry)
          reject(new TVTimeoutError(opts.what, opts.timeoutMs))
        }, opts.timeoutMs),
      }
      // 'error' matching by event alone is too aggressive when other requests are
      // in flight, but errors echo request_id on modern firmware; keep it simple.
      this.pending.add(entry)
    })
  }
}

function describe(built: BuiltArtRequest): string {
  try {
    const data = JSON.parse(built.envelope.params.data) as { request?: string }
    return `response to "${data.request}"`
  } catch {
    return 'art request response'
  }
}
