import { createServer, type Server } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { DashboardService } from '../service/dashboard.js'
import { registerTools } from './tools.js'

export function buildMcpServer(getService: () => DashboardService): McpServer {
  const server = new McpServer({ name: 'art-dash', version: '0.1.0' })
  registerTools(server, getService)
  return server
}

/** Run the MCP server on stdio (launched as a subprocess by the MCP client). */
export async function serveStdio(getService: () => DashboardService): Promise<void> {
  const server = buildMcpServer(getService)
  await server.connect(new StdioServerTransport())
}

export interface HttpServeOptions {
  port?: number
  host?: string
}

/**
 * Run the MCP server over streamable HTTP as a long-lived background daemon.
 * Stateless mode: each request gets a fresh transport, which keeps the server
 * simple and lets any number of agents call in. Binds localhost by default.
 */
export async function serveHttp(getService: () => DashboardService, opts: HttpServeOptions = {}): Promise<Server> {
  const port = opts.port ?? 8787
  const host = opts.host ?? '127.0.0.1'

  const httpServer = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (!req.url || !req.url.startsWith('/mcp')) {
      res.writeHead(404).end()
      return
    }
    try {
      const server = buildMcpServer(getService)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' })
      }
      res.end(JSON.stringify({ error: (err as Error).message }))
    }
  })

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(port, host, resolve)
  })
  return httpServer
}
