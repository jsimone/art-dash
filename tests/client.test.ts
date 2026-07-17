import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FrameTVClient } from '../src/tv/client.js'
import { TVProtocolError, TVTimeoutError } from '../src/errors.js'
import { MockFrameTV } from './mock-tv.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200_000, 7)])

function clientFor(tv: MockFrameTV, extra: Partial<ConstructorParameters<typeof FrameTVClient>[0]> = {}): FrameTVClient {
  return new FrameTVClient({
    host: '127.0.0.1',
    appName: 'test',
    artUrlOverride: tv.artUrl,
    remoteUrlOverride: tv.remoteUrl,
    uploadSpacingMs: 0,
    ...extra,
  })
}

let tv: MockFrameTV
let client: FrameTVClient

afterEach(async () => {
  client?.close()
  await tv?.stop()
})

describe('FrameTVClient', () => {
  beforeEach(async () => {
    tv = new MockFrameTV()
    await tv.start()
    client = clientFor(tv)
  })

  it('uploads an image: header framing, exact bytes, content id returned', async () => {
    const contentId = await client.uploadImage(PNG)
    expect(contentId).toBe('MY_F0001')

    expect(tv.uploads).toHaveLength(1)
    const upload = tv.uploads[0]!
    expect(upload.bytes.equals(PNG)).toBe(true)
    expect(upload.header).toMatchObject({
      num: 0,
      total: 1,
      fileLength: PNG.length,
      fileType: 'png',
      secKey: 'mock-sec-key',
      version: '0.0.1',
    })

    const sent = tv.requestsNamed('send_image')[0]!
    expect(sent['file_size']).toBe(PNG.length)
    expect(sent['matte_id']).toBe('none')
  })

  it('works when image_added does not echo request_id (event-name matching)', async () => {
    // Default mock behavior: no request_id on image_added.
    const id = await client.uploadImage(PNG, { fileType: 'png' })
    expect(id).toBe('MY_F0001')
  })

  it('rejects non-image buffers', async () => {
    await expect(client.uploadImage(Buffer.from('hello'))).rejects.toThrow(/not a valid PNG or JPEG/)
  })

  it('round-trips artmode status, content list, select, delete, current art', async () => {
    await client.uploadImage(PNG)
    await client.uploadImage(PNG)

    expect(await client.getArtModeStatus()).toBe(true)
    await client.setArtMode(false)

    const items = await client.listArt()
    expect(items.map((i) => i.content_id)).toEqual(['MY_F0001', 'MY_F0002'])

    await client.selectImage('MY_F0002')
    const selected = tv.requestsNamed('select_image')[0]!
    expect(selected['content_id']).toBe('MY_F0002')
    expect(selected['show']).toBe(true)

    expect((await client.getCurrentArt())?.contentId).toBe('MY_F0002')

    await client.deleteImages(['MY_F0001'])
    expect((await client.listArt()).map((i) => i.content_id)).toEqual(['MY_F0002'])
  })

  it('detects and caches the api version', async () => {
    expect(await client.getApiVersion()).toBe('4.3.4.0')
    expect(await client.getApiVersion()).toBe('4.3.4.0')
    expect(tv.requestsNamed('api_version')).toHaveLength(1)
  })

  it('captures the pairing token from the remote channel', async () => {
    await tv.stop()
    tv = new MockFrameTV({ token: 'tok-42' })
    await tv.start()
    let received: string | undefined
    client = clientFor(tv, { onToken: (t) => (received = t) })
    await client.pair({ timeoutMs: 2000 })
    expect(received).toBe('tok-42')
  })
})

describe('FrameTVClient upload error routing', () => {
  it('surfaces a send_image error reply as TVProtocolError, not a timeout', async () => {
    // The TV answers send_image with an error echoing the request_id while the
    // image_added waiter is parked. The error must reach the request.
    tv = new MockFrameTV({ failRequests: new Set(['send_image']) })
    await tv.start()
    client = clientFor(tv)
    await expect(client.uploadImage(PNG)).rejects.toThrow(TVProtocolError)
  })

  it('surfaces a bare error reply (no request_id, legacy firmware) as TVProtocolError', async () => {
    tv = new MockFrameTV({ bareErrorRequests: new Set(['send_image']) })
    await tv.start()
    client = clientFor(tv)
    await expect(client.uploadImage(PNG)).rejects.toThrow(TVProtocolError)
  })

  it('a failed upload does not poison the next upload', async () => {
    // Upload 1 fails before image_added; its waiter must be cancelled, not
    // left behind to steal upload 2's image_added.
    tv = new MockFrameTV({ failRequests: new Set(['send_image']) })
    await tv.start()
    client = clientFor(tv)
    await expect(client.uploadImage(PNG)).rejects.toThrow(TVProtocolError)

    tv.opts.failRequests = new Set()
    await expect(client.uploadImage(PNG)).resolves.toBe('MY_F0001')
    expect(tv.uploads).toHaveLength(1)
  })
})

describe('FrameTVClient error paths', () => {
  it('surfaces TV error events as TVProtocolError', async () => {
    tv = new MockFrameTV({ failRequests: new Set(['get_content_list']) })
    await tv.start()
    client = clientFor(tv)
    await expect(client.listArt()).rejects.toThrow(TVProtocolError)
  })

  it('times out when the TV never replies', async () => {
    tv = new MockFrameTV({ silentRequests: new Set(['get_artmode_status']) })
    await tv.start()
    client = clientFor(tv, { timeoutMs: 500 })
    await expect(client.getArtModeStatus()).rejects.toThrow(TVTimeoutError)
  })

  it('rejects cleanly when unauthorized', async () => {
    tv = new MockFrameTV({ unauthorized: true })
    await tv.start()
    client = clientFor(tv)
    await expect(client.listArt()).rejects.toThrow(/denied|authoriz/i)
  })
})
