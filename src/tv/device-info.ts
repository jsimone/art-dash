import { TVUnreachableError } from '../errors.js'
import { INFO_PORT } from './protocol.js'

export interface DeviceInfo {
  name?: string
  model?: string
  modelName?: string
  powerState?: string
  tokenAuthSupport: boolean
  frameTvSupport: boolean
  raw: unknown
}

/**
 * Cheap reachability + capability probe. Works even when the TV is in
 * standby/art mode (the HTTP endpoint stays up); fails fast when fully off.
 */
export async function getDeviceInfo(host: string, opts: { timeoutMs?: number; port?: number } = {}): Promise<DeviceInfo> {
  const timeoutMs = opts.timeoutMs ?? 5_000
  const url = `http://${host}:${opts.port ?? INFO_PORT}/api/v2/`
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    throw new TVUnreachableError(host, (err as Error).message)
  }
  if (!res.ok) {
    throw new TVUnreachableError(host, `device info endpoint returned HTTP ${res.status}`)
  }
  const body = (await res.json()) as {
    name?: string
    device?: {
      modelName?: string
      model?: string
      name?: string
      PowerState?: string
      TokenAuthSupport?: string
      FrameTVSupport?: string
    }
  }
  return {
    name: body.device?.name ?? body.name,
    model: body.device?.model,
    modelName: body.device?.modelName,
    powerState: body.device?.PowerState,
    tokenAuthSupport: body.device?.TokenAuthSupport === 'true',
    frameTvSupport: body.device?.FrameTVSupport === 'true',
    raw: body,
  }
}
