/**
 * Fixed-port discovery beacon for dsh Desktop hosts that bind an ephemeral
 * webserver port (`--port 0`). The beacon binds the first free port of
 * {@link BEACON_PORTS}, answers `/ext/bridge-config` with the real bridge URL,
 * and lets the extension find this instance with a bounded probe list.
 *
 * Hardening (mirrors `natgurlain/dsh-browser-agent`, MIT):
 *  - binds loopback only;
 *  - sends no CORS headers, so a web page cannot read the answer;
 *  - rejects a foreign `Host` header (DNS rebinding);
 *  - carries no secret — the WebSocket itself authenticates every client.
 *
 * @module
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { BEACON_PORTS, BRIDGE_CONFIG_PATH, type BridgeConfigPayload } from './protocol.ts'

/** Host authorities a browser on this machine may send. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

/** One bound discovery beacon. */
export interface DiscoveryBeacon {
  /** The port actually bound. */
  port: number
  /** Stop listening and release the port. */
  close(): Promise<void>
}

/**
 * Bind the first free beacon port.
 *
 * @param hostPort - the real webserver port (or a getter, for late binding).
 * @param ports - candidate ports, tried in order.
 * @param warn - diagnostics sink, silent by default.
 * @returns the bound beacon, or undefined when every candidate is busy.
 */
export async function startDiscoveryBeacon(
  hostPort: number | (() => number | undefined),
  ports: readonly number[] = BEACON_PORTS,
  warn: (message: string) => void = () => {},
): Promise<DiscoveryBeacon | undefined> {
  for (const port of ports) {
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const host = (req.headers.host ?? '').split(':')[0] ?? ''
      if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
        res.writeHead(403).end()
        return
      }
      const path = new URL(req.url ?? '/', 'http://localhost').pathname
      if (path !== BRIDGE_CONFIG_PATH) {
        res.writeHead(404).end()
        return
      }
      const realPort = typeof hostPort === 'function' ? hostPort() : hostPort
      if (realPort === undefined) {
        res.writeHead(503).end()
        return
      }
      const payload: BridgeConfigPayload = { wsUrl: `ws://127.0.0.1:${realPort}/ext/bridge` }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    })
    const bound = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => resolve(true))
    })
    if (bound) {
      const actualPort = (server.address() as { port: number }).port
      return {
        port: actualPort,
        close: () => new Promise<void>((resolve) => { server.close(() => resolve()) }),
      }
    }
  }
  warn('browser bridge: no free discovery beacon port')
  return undefined
}
