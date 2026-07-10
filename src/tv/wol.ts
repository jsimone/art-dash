import dgram from 'node:dgram'
import { TVUnreachableError } from '../errors.js'
import { getDeviceInfo } from './device-info.js'

/** Send a Wake-on-LAN magic packet (6×0xFF followed by the MAC 16 times). */
export function sendWakeOnLan(mac: string, opts: { broadcast?: string; port?: number } = {}): Promise<void> {
  const cleaned = mac.replace(/[^0-9a-fA-F]/g, '')
  if (cleaned.length !== 12) {
    return Promise.reject(new TVUnreachableError(mac, `"${mac}" is not a valid MAC address`))
  }
  const macBytes = Buffer.from(cleaned, 'hex')
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => macBytes)])

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', (err) => {
      socket.close()
      reject(err)
    })
    socket.bind(() => {
      socket.setBroadcast(true)
      socket.send(packet, opts.port ?? 9, opts.broadcast ?? '255.255.255.255', (err) => {
        socket.close()
        if (err) reject(err)
        else resolve()
      })
    })
  })
}

/** Send WoL and poll the device-info endpoint until the TV responds. */
export async function wakeAndWait(
  host: string,
  mac: string,
  opts: { timeoutMs?: number; pollIntervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 30_000
  const pollIntervalMs = opts.pollIntervalMs ?? 2_000
  await sendWakeOnLan(mac)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await getDeviceInfo(host, { timeoutMs: Math.min(pollIntervalMs, 3_000) })
      return
    } catch {
      if (Date.now() >= deadline) {
        throw new TVUnreachableError(host, `TV did not come online within ${timeoutMs}ms after Wake-on-LAN`)
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs))
    }
  }
}
