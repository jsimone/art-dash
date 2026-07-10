import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const stateSchema = z.object({
  version: z.literal(1),
  /** Pairing token issued by the TV on first approved connection. */
  token: z.string().optional(),
  /** Content ids of images uploaded by this tool, oldest first. Cleanup only ever touches these. */
  dashboardContentIds: z.array(z.string()),
  /** Detected art API version, cached to skip re-detection. */
  apiVersion: z.string().optional(),
  lastPushAt: z.string().optional(),
})

export type State = z.infer<typeof stateSchema>

const EMPTY_STATE: State = { version: 1, dashboardContentIds: [] }

/**
 * Single-JSON-file persistence with atomic writes (temp + rename).
 * A corrupt file is moved aside to `<file>.bak` and replaced with fresh state
 * rather than crashing the service.
 */
export class StateStore {
  private state: State
  readonly warnings: string[] = []

  constructor(readonly filePath: string) {
    this.state = this.load()
  }

  private load(): State {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf8')
    } catch {
      return { ...EMPTY_STATE, dashboardContentIds: [] }
    }
    try {
      return stateSchema.parse(JSON.parse(raw))
    } catch {
      const backup = `${this.filePath}.bak`
      try {
        renameSync(this.filePath, backup)
        this.warnings.push(`State file was corrupt; moved to ${backup} and starting fresh`)
      } catch {
        this.warnings.push('State file was corrupt and could not be backed up; starting fresh')
      }
      return { ...EMPTY_STATE, dashboardContentIds: [] }
    }
  }

  get(): State {
    return this.state
  }

  update(patch: Partial<Omit<State, 'version'>>): State {
    this.state = { ...this.state, ...patch }
    this.persist()
    return this.state
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const tmp = join(dirname(this.filePath), `.state-${randomUUID()}.tmp`)
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8')
    renameSync(tmp, this.filePath)
  }
}
