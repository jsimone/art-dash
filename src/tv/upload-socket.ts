import net from 'node:net'
import tls from 'node:tls'
import { once } from 'node:events'
import { TVUploadError } from '../errors.js'
import type { UploadConnInfo } from './protocol.js'

export interface UploadFileInfo {
  fileName: string
  fileType: 'png' | 'jpg'
  fileLength: number
  secKey?: string
}

const CHUNK_SIZE = 64 * 1024

/**
 * Second phase of an image upload: the TV opens a data socket and tells us
 * where via `conn_info`. We connect (TLS when `secured`), send a 4-byte
 * big-endian length prefix + JSON header, then stream the image bytes.
 */
export async function uploadImageData(
  connInfo: UploadConnInfo,
  fileInfo: UploadFileInfo,
  data: Buffer,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 30_000

  const socket: net.Socket = connInfo.secured
    ? tls.connect({ host: connInfo.ip, port: connInfo.port, rejectUnauthorized: false })
    : net.connect({ host: connInfo.ip, port: connInfo.port })

  const failTimer = setTimeout(() => socket.destroy(new Error(`upload timed out after ${timeoutMs}ms`)), timeoutMs)

  try {
    await once(socket, connInfo.secured ? 'secureConnect' : 'connect')

    const header = Buffer.from(
      JSON.stringify({
        num: 0,
        total: 1,
        fileLength: fileInfo.fileLength,
        fileName: fileInfo.fileName,
        fileType: fileInfo.fileType,
        secKey: fileInfo.secKey ?? '',
        version: '0.0.1',
      }),
      'utf8',
    )
    const prefix = Buffer.alloc(4)
    prefix.writeUInt32BE(header.length, 0)

    await write(socket, Buffer.concat([prefix, header]))
    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
      await write(socket, data.subarray(offset, offset + CHUNK_SIZE))
    }

    // Let the TV read everything; it closes the socket when done.
    socket.end()
    await new Promise<void>((resolve, reject) => {
      socket.once('close', () => resolve())
      socket.once('error', reject)
    })
  } catch (err) {
    socket.destroy()
    throw new TVUploadError((err as Error).message)
  } finally {
    clearTimeout(failTimer)
  }
}

function write(socket: net.Socket, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = socket.write(chunk, (err) => (err ? reject(err) : undefined))
    if (ok) resolve()
    else socket.once('drain', resolve)
  })
}
