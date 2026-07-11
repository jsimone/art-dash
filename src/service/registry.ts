import { loadAllConfigs, type ConfigOverrides, type MultiConfig } from '../config.js'
import { ConfigError } from '../errors.js'
import { StateStore } from '../state.js'
import { DashboardService, type DashboardServiceOptions } from './dashboard.js'

export interface TvInfo {
  name: string
  ip: string
  mac?: string
  isDefault: boolean
  paired: boolean
}

/**
 * The seam between "which TV?" and "a service for that TV". The MCP layer and
 * CLI depend on this interface; tests substitute a single-service stub.
 */
export interface ServiceProvider {
  /** Service for the named TV, or the default TV when omitted. */
  get(tv?: string): DashboardService
  /** Resolve an optional TV name to a configured name, throwing on unknowns. */
  resolveName(tv?: string): string
  list(): TvInfo[]
}

/**
 * Lazily builds one DashboardService (client + state file) per configured TV.
 * Config is re-read on each resolution so a config edit (e.g. adding a second
 * TV) is picked up by a long-running MCP server without a restart; services
 * are cached by name so connections and state stores are reused.
 */
export class ServiceRegistry implements ServiceProvider {
  private readonly services = new Map<string, DashboardService>()

  constructor(
    private readonly overrides: ConfigOverrides = {},
    private readonly serviceOpts: DashboardServiceOptions = {},
  ) {}

  private multi(): MultiConfig {
    return loadAllConfigs(this.overrides)
  }

  resolveName(tv?: string): string {
    const multi = this.multi()
    const name = tv ?? multi.defaultTv
    if (!multi.tvs[name]) {
      throw new ConfigError(`Unknown TV "${name}". Configured TVs: ${Object.keys(multi.tvs).join(', ')}`)
    }
    return name
  }

  get(tv?: string): DashboardService {
    const multi = this.multi()
    const name = tv ?? multi.defaultTv
    const config = multi.tvs[name]
    if (!config) {
      throw new ConfigError(`Unknown TV "${name}". Configured TVs: ${Object.keys(multi.tvs).join(', ')}`)
    }
    let service = this.services.get(name)
    if (!service) {
      service = new DashboardService(config, new StateStore(config.stateFile), this.serviceOpts)
      this.services.set(name, service)
    }
    return service
  }

  list(): TvInfo[] {
    const multi = this.multi()
    return Object.values(multi.tvs).map((config) => ({
      name: config.tvName,
      ip: config.tvIp,
      mac: config.tvMac,
      isDefault: config.tvName === multi.defaultTv,
      paired: (this.services.get(config.tvName)?.state ?? new StateStore(config.stateFile)).get().token !== undefined,
    }))
  }

  closeAll(): void {
    for (const service of this.services.values()) service.close()
    this.services.clear()
  }
}
