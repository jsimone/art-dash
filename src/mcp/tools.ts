import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { toArtDashError } from '../errors.js'
import type { DashboardService } from '../service/dashboard.js'
import type { ServiceProvider } from '../service/registry.js'

const tvParam = z
  .string()
  .optional()
  .describe('Which TV to target, by configured name (see list_tvs). Omit for the default TV.')

/**
 * Register all art-dash tools on an MCP server. Handlers serialize through a
 * per-TV mutex (a TV mishandles concurrent operations, but different TVs are
 * independent) and report failures as structured {code, message, hint} —
 * actionable for an agent, never a stack trace.
 */
export function registerTools(server: McpServer, provider: ServiceProvider): void {
  const mutexes = new Map<string, Promise<unknown>>()
  const locked = <T>(tvName: string, fn: () => Promise<T>): Promise<T> => {
    const prev = mutexes.get(tvName) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    mutexes.set(tvName, next.catch(() => undefined))
    return next
  }

  const respond = async (fn: () => Promise<Record<string, unknown>>): Promise<CallToolResult> => {
    try {
      const result = await fn()
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      }
    } catch (err) {
      const e = toArtDashError(err)
      const payload = { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) }
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      }
    }
  }

  const run = (tv: string | undefined, fn: (svc: DashboardService) => Promise<Record<string, unknown>>): Promise<CallToolResult> =>
    respond(() => {
      const name = provider.resolveName(tv)
      return locked(name, () => fn(provider.get(name)))
    })

  server.registerTool(
    'list_tvs',
    {
      title: 'List configured TVs',
      description:
        'List the configured TVs: name (the value for the "tv" parameter on the other tools), IP address, pairing state, and which TV is the default when "tv" is omitted.',
      inputSchema: {},
    },
    async () =>
      respond(async () => {
        const tvs = provider.list()
        return { count: tvs.length, tvs }
      }),
  )

  server.registerTool(
    'push_dashboard',
    {
      title: 'Push dashboard image to TV',
      description:
        'The main tool for dashboard updates: upload an image file (PNG or JPEG, ideally 3840x2160) to a Samsung Frame TV, display it in art mode, and delete previously pushed dashboard images so TV storage does not fill up. Takes a file path — write the generated image to disk first. Only images uploaded by this server are ever deleted.',
      inputSchema: {
        image_path: z.string().describe('Absolute path of the PNG/JPEG image file to push'),
        matte: z.string().optional().describe('Matte style id, default "none" (full-bleed)'),
        keep: z.number().int().min(1).optional().describe('How many pushed images to keep on the TV (default 1, the one just pushed)'),
        tv: tvParam,
      },
    },
    async ({ image_path, matte, keep, tv }) =>
      run(tv, async (svc) => {
        const result = await svc.pushDashboard(image_path, { matte, keep })
        return { content_id: result.contentId, deleted: result.deleted, warnings: result.warnings }
      }),
  )

  server.registerTool(
    'upload_image',
    {
      title: 'Upload image without displaying it',
      description:
        'Upload a PNG/JPEG file to the TV art library without changing what is displayed. The image is tracked as a dashboard image (eligible for cleanup by later push_dashboard calls).',
      inputSchema: {
        image_path: z.string().describe('Absolute path of the PNG/JPEG image file to upload'),
        matte: z.string().optional().describe('Matte style id, default "none"'),
        tv: tvParam,
      },
    },
    async ({ image_path, matte, tv }) =>
      run(tv, async (svc) => {
        const { contentId } = await svc.uploadOnly(image_path, { matte })
        return { content_id: contentId }
      }),
  )

  server.registerTool(
    'set_active_art',
    {
      title: 'Display a specific artwork',
      description: 'Make the TV display the artwork with the given content id in art mode.',
      inputSchema: {
        content_id: z.string().describe('Content id, e.g. "MY_F0012" (see list_art)'),
        tv: tvParam,
      },
    },
    async ({ content_id, tv }) =>
      run(tv, async (svc) => {
        await svc.setActive(content_id)
        return { content_id, displayed: true }
      }),
  )

  server.registerTool(
    'delete_art',
    {
      title: 'Delete artworks from the TV',
      description:
        'Delete artworks by content id. By default only images uploaded by this server can be deleted; pass force=true to delete other art (use with care — this removes the user\'s own images).',
      inputSchema: {
        content_ids: z.array(z.string()).min(1).describe('Content ids to delete'),
        force: z.boolean().optional().describe('Allow deleting images not uploaded by this server'),
        tv: tvParam,
      },
    },
    async ({ content_ids, force, tv }) =>
      run(tv, async (svc) => {
        const { deleted, refused } = await svc.deleteArt(content_ids, { force })
        return { deleted, refused }
      }),
  )

  server.registerTool(
    'list_art',
    {
      title: 'List artworks on the TV',
      description:
        'List artworks in the TV art library. Each item includes "tracked": true when the image was uploaded by this server (i.e. a dashboard image safe to delete).',
      inputSchema: {
        category: z.string().optional().describe('Optional category filter (default: user content)'),
        tv: tvParam,
      },
    },
    async ({ category, tv }) =>
      run(tv, async (svc) => {
        const items = await svc.listArt(category)
        return { count: items.length, items }
      }),
  )

  server.registerTool(
    'get_status',
    {
      title: 'Get TV and service status',
      description:
        'Report TV reachability, model, power state, art mode status, currently displayed art, pairing state, and which content ids this server is tracking. Never fails — returns reachable:false with an error field when the TV is off.',
      inputSchema: { tv: tvParam },
    },
    async ({ tv }) => run(tv, async (svc) => ({ ...(await svc.status()) })),
  )

  server.registerTool(
    'art_mode_on',
    {
      title: 'Turn art mode on',
      description: 'Switch the TV into art mode (from TV/apps mode).',
      inputSchema: { tv: tvParam },
    },
    async ({ tv }) =>
      run(tv, async (svc) => {
        await svc.setArtMode(true)
        return { art_mode: 'on' }
      }),
  )

  server.registerTool(
    'art_mode_off',
    {
      title: 'Turn art mode off',
      description: 'Switch the TV out of art mode.',
      inputSchema: { tv: tvParam },
    },
    async ({ tv }) =>
      run(tv, async (svc) => {
        await svc.setArtMode(false)
        return { art_mode: 'off' }
      }),
  )

  server.registerTool(
    'wake_tv',
    {
      title: 'Wake the TV',
      description:
        'Send a Wake-on-LAN packet (requires the TV MAC address in configuration) and wait until the TV responds on the network.',
      inputSchema: { tv: tvParam },
    },
    async ({ tv }) =>
      run(tv, async (svc) => {
        await svc.wake()
        return { awake: true }
      }),
  )
}
