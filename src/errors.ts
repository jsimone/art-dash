/**
 * Error taxonomy for art-dash. Every error carries a stable `code` and an
 * actionable `hint` so MCP tool results and CLI output can tell the caller
 * what to do next instead of dumping a stack trace.
 */
export class ArtDashError extends Error {
  readonly code: string
  readonly hint?: string

  constructor(code: string, message: string, hint?: string) {
    super(message)
    this.name = new.target.name
    this.code = code
    this.hint = hint
  }
}

export class ConfigError extends ArtDashError {
  constructor(message: string, hint?: string) {
    super('CONFIG', message, hint ?? 'Set ARTDASH_TV_IP (and optionally ARTDASH_TV_MAC), or create ~/.art-dash/config.json')
  }
}

export class TVUnreachableError extends ArtDashError {
  constructor(host: string, cause?: string) {
    super(
      'TV_UNREACHABLE',
      `TV at ${host} is unreachable${cause ? `: ${cause}` : ''}`,
      'The TV may be fully powered off or the IP may be wrong. Try wake_tv (requires TV MAC configured) or verify the IP in the TV network settings.',
    )
  }
}

export class TVNotPairedError extends ArtDashError {
  constructor(detail?: string) {
    super(
      'TV_NOT_PAIRED',
      `TV refused the connection${detail ? `: ${detail}` : ''}`,
      'Run `art-dash pair` and approve the permission prompt on the TV screen.',
    )
  }
}

export class TVTimeoutError extends ArtDashError {
  constructor(what: string, timeoutMs: number) {
    super(
      'TV_TIMEOUT',
      `Timed out after ${timeoutMs}ms waiting for ${what}`,
      'The TV may be asleep or busy. Retry; if it persists, power-cycle art mode or check network.',
    )
  }
}

export class TVProtocolError extends ArtDashError {
  readonly payload?: unknown

  constructor(message: string, payload?: unknown) {
    super('TV_PROTOCOL', message, 'The TV returned an error event. This can be firmware-specific; the raw payload is included.')
    this.payload = payload
  }
}

export class TVUploadError extends ArtDashError {
  constructor(message: string) {
    super('TV_UPLOAD', message, 'Upload over the TV data socket failed. Retry; make sure the image is a valid JPEG or PNG.')
  }
}

export class NotFrameTVError extends ArtDashError {
  constructor(model: string) {
    super(
      'NOT_FRAME_TV',
      `TV model ${model} does not report Frame TV (art mode) support`,
      'Art mode uploads only work on Samsung Frame TVs.',
    )
  }
}

/** Normalize any thrown value into an ArtDashError for reporting. */
export function toArtDashError(err: unknown): ArtDashError {
  if (err instanceof ArtDashError) return err
  const message = err instanceof Error ? err.message : String(err)
  return new ArtDashError('UNKNOWN', message)
}
