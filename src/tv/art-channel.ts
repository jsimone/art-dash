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
  signal?: AbortSignal
  onAbort?: () => void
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
      for (const p of [...this.pending]) {
        this.settle(p)
        p.reject(new TVProtocolError('art channel closed while waiting for a response'))
      }
    })
  }

  /**
   * Route an inbound d2d message to a waiter.
   *
   * A message echoing a `request_id` belongs to that request's waiter — even
   * when an earlier-registered waiter would match on event name alone. In
   * particular, an `error` reply to `send_image` must reach the `send_image`
   * request, not the `image_added` waiter parked next to it during an upload.
   *
   * Event-name matching is the fallback for firmware that emits bare events
   * (no request_id). There the *latest* waiter wins: it belongs to the
   * operation currently in flight, while an older waiter for the same event
   * is a leftover from an operation that already finished.
   */
  private dispatch(d2d: D2dMessage): void {
    if (d2d.request_id !== undefined) {
      for (const p of this.pending) {
        if (p.requestId !== undefined && p.requestId === d2d.request_id) {
          return this.respond(p, d2d)
        }
      }
    }
    let latest: Pending | undefined
    for (const p of this.pending) {
      if (p.events.includes(d2d.event)) latest = p
    }
    if (latest) this.respond(latest, d2d)
  }

  /** Remove a waiter and detach its cancel hook. */
  private settle(p: Pending): void {
    this.pending.delete(p)
    clearTimeout(p.timer)
    if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort)
  }

  private respond(p: Pending, d2d: D2dMessage): void {
    this.settle(p)
    if (d2d.event === 'error') {
      p.reject(new TVProtocolError(`TV returned an error for the request`, d2d))
    } else {
      p.resolve(d2d)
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

  /**
   * Wait for a bare event (e.g. `image_added` after the upload socket closes).
   * Pass an AbortSignal to cancel the wait when the surrounding operation
   * fails: a waiter left behind would keep matching this event (and `error`)
   * until it timed out, stealing them from the next operation.
   */
  waitForEvent(event: string, timeoutMs: number, opts: { signal?: AbortSignal } = {}): Promise<D2dMessage> {
    return this.wait({ events: [event], timeoutMs, what: `event "${event}"`, signal: opts.signal })
  }

  private wait(opts: {
    requestId?: string
    events: string[]
    timeoutMs: number
    what: string
    signal?: AbortSignal
  }): Promise<D2dMessage> {
    return new Promise<D2dMessage>((resolve, reject) => {
      const entry: Pending = {
        requestId: opts.requestId,
        events: [...opts.events, 'error'],
        resolve,
        reject,
        timer: setTimeout(() => {
          this.settle(entry)
          reject(new TVTimeoutError(opts.what, opts.timeoutMs))
        }, opts.timeoutMs),
        signal: opts.signal,
      }
      if (opts.signal) {
        entry.onAbort = () => {
          this.settle(entry)
          reject(new Error(`wait for ${opts.what} was cancelled`))
        }
        if (opts.signal.aborted) {
          entry.onAbort()
          return
        }
        opts.signal.addEventListener('abort', entry.onAbort, { once: true })
      }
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
