#!/usr/bin/env node
// Scan the local network for Samsung TVs (anything answering the TV API on
// port 8001) and print one JSON line per TV found. No dependencies; Node 20+.
//
// Usage:
//   node scripts/discover-tvs.mjs               # scan all local /24 subnets
//   node scripts/discover-tvs.mjs 192.168.1     # scan one /24 prefix
import net from 'node:net'
import http from 'node:http'
import { networkInterfaces } from 'node:os'

const CONCURRENCY = 64

function localPrefixes() {
  const prefixes = new Set()
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) {
        prefixes.add(a.address.split('.').slice(0, 3).join('.'))
      }
    }
  }
  return [...prefixes]
}

function portOpen(ip, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port, timeout: timeoutMs })
    sock.on('connect', () => { sock.destroy(); resolve(true) })
    sock.on('error', () => resolve(false))
    sock.on('timeout', () => { sock.destroy(); resolve(false) })
  })
}

function deviceInfo(ip) {
  return new Promise((resolve) => {
    const req = http.get({ host: ip, port: 8001, path: '/api/v2/', timeout: 2000 }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => {
        try { resolve(JSON.parse(body)) } catch { resolve(null) }
      })
    })
    req.on('error', () => resolve(null))
    req.on('timeout', () => { req.destroy(); resolve(null) })
  })
}

const prefixes = process.argv[2] ? [process.argv[2]] : localPrefixes()
if (prefixes.length === 0) {
  console.error('No local IPv4 networks found')
  process.exit(1)
}

let found = 0
for (const prefix of prefixes) {
  console.error(`scanning ${prefix}.0/24 ...`)
  const ips = Array.from({ length: 253 }, (_, i) => `${prefix}.${i + 2}`)
  const open = []
  for (let i = 0; i < ips.length; i += CONCURRENCY) {
    await Promise.all(ips.slice(i, i + CONCURRENCY).map(async (ip) => {
      if (await portOpen(ip, 8001)) open.push(ip)
    }))
  }
  for (const ip of open) {
    const info = await deviceInfo(ip)
    const d = info?.device
    if (!d) continue
    found++
    console.log(JSON.stringify({
      ip,
      name: d.name,
      model: d.modelName,
      frameTv: d.FrameTVSupport === 'true',
      mac: d.wifiMac,
      tokenAuth: d.TokenAuthSupport === 'true',
      power: d.PowerState,
    }))
  }
}
if (found === 0) {
  console.error('NO_TVS_FOUND')
  process.exit(2)
}
