import { randomUUID } from 'node:crypto'
import { z } from 'zod'

/** Websocket channel endpoint for art mode on Frame TVs. */
export const ART_ENDPOINT = 'com.samsung.art-app'
/** Websocket channel endpoint for remote control (pairing + key presses). */
export const REMOTE_ENDPOINT = 'samsung.remote.control'

export const SECURE_PORT = 8002
export const INFO_PORT = 8001

/**
 * Frame TVs 2022 and newer report art API >= 4.x and use slightly different
 * request shapes than 2021-and-earlier models. We call the 2022+ shapes the
 * "modern" variant and fall back to "legacy" when the reported version is old.
 */
export type ApiVariant = 'modern' | 'legacy'

export function apiVariantFromVersion(version: string | undefined): ApiVariant {
  if (!version) return 'modern'
  const major = Number.parseInt(version, 10)
  return Number.isFinite(major) && major < 4 ? 'legacy' : 'modern'
}

export function channelUrl(host: string, endpoint: string, appName: string, token?: string): string {
  const name = Buffer.from(appName, 'utf8').toString('base64')
  const tokenParam = token ? `&token=${encodeURIComponent(token)}` : ''
  return `wss://${host}:${SECURE_PORT}/api/v2/channels/${endpoint}?name=${name}${tokenParam}`
}

/** Envelope sent over the art channel. `data` is a JSON-serialized string per the TV protocol. */
export interface ArtRequestEnvelope {
  method: 'ms.channel.emit'
  params: {
    event: 'art_app_request'
    to: 'host'
    data: string
  }
}

export interface BuiltArtRequest {
  envelope: ArtRequestEnvelope
  requestId: string
}

export function buildArtRequest(request: string, extra: Record<string, unknown> = {}, requestId: string = randomUUID()): BuiltArtRequest {
  const data: Record<string, unknown> = {
    request,
    request_id: requestId,
    id: requestId,
    ...extra,
  }
  return {
    envelope: {
      method: 'ms.channel.emit',
      params: {
        event: 'art_app_request',
        to: 'host',
        data: JSON.stringify(data),
      },
    },
    requestId,
  }
}

export interface SendImageOptions {
  fileType: 'png' | 'jpg'
  fileSize: number
  date?: Date
  matte?: string
  portraitMatte?: string
}

/**
 * Build the `send_image` request that initiates an upload. Both API variants
 * accept this shape; legacy firmware simply ignores `portrait_matte_id`.
 */
export function buildSendImage(opts: SendImageOptions): BuiltArtRequest {
  const connectionId = Math.floor(Math.random() * 4 * 1024 * 1024 * 1024)
  // The TV only correlates the data-socket upload back to this request (and
  // emits image_added) when conn_info.id equals the request_id. conn_info is
  // a nested object, not a JSON string, matching the reference implementations.
  const requestId = randomUUID()
  return buildArtRequest(
    'send_image',
    {
      file_type: opts.fileType,
      file_size: opts.fileSize,
      image_date: formatImageDate(opts.date ?? new Date()),
      matte_id: opts.matte ?? 'none',
      portrait_matte_id: opts.portraitMatte ?? 'none',
      conn_info: {
        d2d_mode: 'socket',
        connection_id: connectionId,
        id: requestId,
      },
    },
    requestId,
  )
}

export function buildSelectImage(variant: ApiVariant, contentId: string, opts: { show?: boolean; category?: string } = {}): BuiltArtRequest {
  const extra: Record<string, unknown> = {
    content_id: contentId,
    show: opts.show ?? true,
  }
  // Legacy firmware requires the "My Pictures" category id on select.
  if (opts.category !== undefined || variant === 'legacy') {
    extra['category_id'] = opts.category ?? 'MY-C0002'
  }
  return buildArtRequest('select_image', extra)
}

export function buildContentList(category?: string): BuiltArtRequest {
  const extra: Record<string, unknown> = {}
  if (category) extra['category'] = category
  return buildArtRequest('get_content_list', extra)
}

export function buildDeleteImageList(contentIds: string[]): BuiltArtRequest {
  return buildArtRequest('delete_image_list', {
    content_id_list: contentIds.map((id) => ({ content_id: id })),
  })
}

export function buildGetArtmodeStatus(): BuiltArtRequest {
  return buildArtRequest('get_artmode_status')
}

export function buildSetArtmodeStatus(on: boolean): BuiltArtRequest {
  return buildArtRequest('set_artmode_status', { value: on ? 'on' : 'off' })
}

export function buildGetCurrentArtwork(): BuiltArtRequest {
  return buildArtRequest('get_current_artwork')
}

export function buildGetApiVersion(variant: ApiVariant): BuiltArtRequest {
  return buildArtRequest(variant === 'legacy' ? 'get_api_version' : 'api_version')
}

export function buildGetMatteList(): BuiltArtRequest {
  return buildArtRequest('get_matte_list')
}

/** Remote-channel key press payload. */
export function buildKeyPress(key: string): Record<string, unknown> {
  return {
    method: 'ms.remote.control',
    params: {
      Cmd: 'Click',
      DataOfCmd: key,
      Option: 'false',
      TypeOfRemote: 'SendRemoteKey',
    },
  }
}

/** `image_date` format expected by the TV: "YYYY:MM:DD HH:MM:SS". */
export function formatImageDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

// ---------------------------------------------------------------------------
// Inbound message parsing
// ---------------------------------------------------------------------------

const inboundSchema = z.object({
  event: z.string(),
  data: z.unknown().optional(),
})

export interface InboundChannelMessage {
  event: string
  data?: unknown
}

export function parseChannelMessage(raw: string): InboundChannelMessage | undefined {
  try {
    const parsed = inboundSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/**
 * `d2d_service_message` events carry their payload as a JSON string in `data`.
 * The inner object has an `event` (e.g. "ready_to_use", "image_added", "error")
 * and usually echoes `request_id`.
 */
export interface D2dMessage {
  event: string
  request_id?: string
  [key: string]: unknown
}

export function parseD2dData(data: unknown): D2dMessage | undefined {
  try {
    const obj = typeof data === 'string' ? JSON.parse(data) : data
    if (obj && typeof obj === 'object' && typeof (obj as Record<string, unknown>)['event'] === 'string') {
      return obj as D2dMessage
    }
    return undefined
  } catch {
    return undefined
  }
}

const connInfoSchema = z.object({
  ip: z.string(),
  port: z.coerce.number(),
  key: z.string().optional(),
  secured: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true' || v === 'True'),
})

export interface UploadConnInfo {
  ip: string
  port: number
  key?: string
  secured: boolean
}

/** Extract the upload-socket connection info from a d2d "ready_to_use" message. */
export function parseUploadConnInfo(msg: D2dMessage): UploadConnInfo | undefined {
  const raw = msg['conn_info']
  if (raw === undefined) return undefined
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
    const parsed = connInfoSchema.safeParse(obj)
    if (!parsed.success) return undefined
    return { ip: parsed.data.ip, port: parsed.data.port, key: parsed.data.key, secured: parsed.data.secured ?? false }
  } catch {
    return undefined
  }
}

export interface ArtItem {
  content_id: string
  category_id?: string
  [key: string]: unknown
}

/** `get_content_list` responses carry the list as a JSON string in `content_list`. */
export function parseContentList(msg: D2dMessage): ArtItem[] {
  const raw = msg['content_list']
  if (raw === undefined) return []
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!Array.isArray(list)) return []
    return list.filter((item): item is ArtItem => !!item && typeof item === 'object' && typeof item.content_id === 'string')
  } catch {
    return []
  }
}

/** Detect image type from magic bytes; used when the caller doesn't specify. */
export function sniffImageType(data: Buffer): 'png' | 'jpg' | undefined {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg'
  return undefined
}
