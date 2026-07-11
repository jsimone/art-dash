import { describe, expect, it } from 'vitest'
import {
  apiVariantFromVersion,
  buildArtRequest,
  buildDeleteImageList,
  buildSelectImage,
  buildSendImage,
  channelUrl,
  formatImageDate,
  parseChannelMessage,
  parseContentList,
  parseD2dData,
  parseUploadConnInfo,
  sniffImageType,
} from '../src/tv/protocol.js'

describe('buildArtRequest', () => {
  it('wraps the request in an ms.channel.emit envelope with JSON string data', () => {
    const { envelope, requestId } = buildArtRequest('get_artmode_status')
    expect(envelope.method).toBe('ms.channel.emit')
    expect(envelope.params.event).toBe('art_app_request')
    expect(envelope.params.to).toBe('host')
    const data = JSON.parse(envelope.params.data)
    expect(data.request).toBe('get_artmode_status')
    expect(data.request_id).toBe(requestId)
    expect(data.id).toBe(requestId)
  })
})

describe('buildSendImage', () => {
  it('includes file metadata and socket conn_info', () => {
    const { envelope, requestId } = buildSendImage({ fileType: 'png', fileSize: 1234 })
    const data = JSON.parse(envelope.params.data)
    expect(data.request).toBe('send_image')
    expect(data.file_type).toBe('png')
    expect(data.file_size).toBe(1234)
    expect(data.matte_id).toBe('none')
    expect(data.portrait_matte_id).toBe('none')
    const connInfo = data.conn_info
    expect(connInfo.d2d_mode).toBe('socket')
    expect(typeof connInfo.connection_id).toBe('number')
    // The TV only emits image_added when conn_info.id matches request_id.
    expect(connInfo.id).toBe(requestId)
  })

  it('formats image_date as YYYY:MM:DD HH:MM:SS', () => {
    const date = new Date(2026, 6, 10, 9, 5, 3)
    expect(formatImageDate(date)).toBe('2026:07:10 09:05:03')
  })
})

describe('buildSelectImage', () => {
  it('modern variant omits category_id unless provided', () => {
    const data = JSON.parse(buildSelectImage('modern', 'MY_F0001').envelope.params.data)
    expect(data.content_id).toBe('MY_F0001')
    expect(data.show).toBe(true)
    expect(data.category_id).toBeUndefined()
  })

  it('legacy variant defaults category_id to MY-C0002', () => {
    const data = JSON.parse(buildSelectImage('legacy', 'MY_F0001').envelope.params.data)
    expect(data.category_id).toBe('MY-C0002')
  })
})

describe('buildDeleteImageList', () => {
  it('wraps ids as content_id objects', () => {
    const data = JSON.parse(buildDeleteImageList(['A', 'B']).envelope.params.data)
    expect(data.content_id_list).toEqual([{ content_id: 'A' }, { content_id: 'B' }])
  })
})

describe('apiVariantFromVersion', () => {
  it('maps 2022+ versions to modern and older to legacy', () => {
    expect(apiVariantFromVersion('4.3.4.0')).toBe('modern')
    expect(apiVariantFromVersion('2.03')).toBe('legacy')
    expect(apiVariantFromVersion(undefined)).toBe('modern')
    expect(apiVariantFromVersion('garbage')).toBe('modern')
  })
})

describe('channelUrl', () => {
  it('base64-encodes the app name and appends the token', () => {
    const url = channelUrl('10.0.0.5', 'com.samsung.art-app', 'art-dash', 'tok123')
    expect(url).toBe('wss://10.0.0.5:8002/api/v2/channels/com.samsung.art-app?name=YXJ0LWRhc2g=&token=tok123')
  })

  it('omits token param when absent', () => {
    expect(channelUrl('tv', 'x', 'a')).not.toContain('token')
  })
})

describe('inbound parsing', () => {
  it('parses channel messages and rejects junk', () => {
    expect(parseChannelMessage('{"event":"ms.channel.ready"}')).toEqual({ event: 'ms.channel.ready' })
    expect(parseChannelMessage('not json')).toBeUndefined()
    expect(parseChannelMessage('{"no_event":1}')).toBeUndefined()
  })

  it('parses d2d data from JSON string or object', () => {
    expect(parseD2dData('{"event":"image_added","content_id":"MY_F1"}')).toMatchObject({ event: 'image_added' })
    expect(parseD2dData({ event: 'x' })).toEqual({ event: 'x' })
    expect(parseD2dData('nope')).toBeUndefined()
  })

  it('parses upload conn_info with string-typed secured/port fields', () => {
    const info = parseUploadConnInfo({
      event: 'ready_to_use',
      conn_info: JSON.stringify({ ip: '1.2.3.4', port: '4321', key: 'k', secured: 'true' }),
    })
    expect(info).toEqual({ ip: '1.2.3.4', port: 4321, key: 'k', secured: true })
  })

  it('parses content_list JSON strings and filters malformed items', () => {
    const items = parseContentList({
      event: 'content_list',
      content_list: JSON.stringify([{ content_id: 'A' }, { nope: true }, { content_id: 'B' }]),
    })
    expect(items.map((i) => i.content_id)).toEqual(['A', 'B'])
  })
})

describe('sniffImageType', () => {
  it('detects png and jpg magic bytes', () => {
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png')
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
    expect(sniffImageType(Buffer.from('GIF89a'))).toBeUndefined()
  })
})
