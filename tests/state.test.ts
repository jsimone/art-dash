import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StateStore } from '../src/state.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'artdash-state-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('StateStore', () => {
  it('starts fresh when no file exists', () => {
    const store = new StateStore(join(dir, 'state.json'))
    expect(store.get()).toEqual({ version: 1, dashboardContentIds: [] })
  })

  it('persists updates and reloads them', () => {
    const file = join(dir, 'state.json')
    new StateStore(file).update({ token: 'abc', dashboardContentIds: ['MY_F1'] })
    const reloaded = new StateStore(file)
    expect(reloaded.get().token).toBe('abc')
    expect(reloaded.get().dashboardContentIds).toEqual(['MY_F1'])
  })

  it('creates parent directories on write', () => {
    const file = join(dir, 'nested', 'deeper', 'state.json')
    new StateStore(file).update({ token: 't' })
    expect(JSON.parse(readFileSync(file, 'utf8')).token).toBe('t')
  })

  it('backs up a corrupt file and starts fresh', () => {
    const file = join(dir, 'state.json')
    writeFileSync(file, '{corrupt', 'utf8')
    const store = new StateStore(file)
    expect(store.get()).toEqual({ version: 1, dashboardContentIds: [] })
    expect(store.warnings.length).toBe(1)
    expect(existsSync(`${file}.bak`)).toBe(true)
  })

  it('treats schema-invalid contents as corrupt', () => {
    const file = join(dir, 'state.json')
    writeFileSync(file, JSON.stringify({ version: 99, dashboardContentIds: 'nope' }), 'utf8')
    const store = new StateStore(file)
    expect(store.get().dashboardContentIds).toEqual([])
  })
})
