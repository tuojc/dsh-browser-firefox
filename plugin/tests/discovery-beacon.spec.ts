import { describe, expect, it } from 'vitest'
import { get as httpGet } from 'node:http'
import { startDiscoveryBeacon } from '../src/discovery-beacon.ts'
import { BEACON_PORTS } from '../src/protocol.ts'

/** Raw HTTP GET with a controlled Host header (fetch overrides it). */
function rawGet(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    httpGet({ hostname: '127.0.0.1', port, path: '/ext/bridge-config', headers: { host } }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    }).on('error', reject)
  })
}

describe('startDiscoveryBeacon', () => {
  it('binds a reserved loopback port and answers the config path', async () => {
    const beacon = await startDiscoveryBeacon(3080, [0])
    // Port 0 means "any free port" in the OS; our helper reports the bound one.
    expect(beacon).toBeDefined()
    const port = beacon!.port
    const response = await fetch(`http://127.0.0.1:${port}/ext/bridge-config`, {
      headers: { host: '127.0.0.1' },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ wsUrl: 'ws://127.0.0.1:3080/ext/bridge' })
    // No CORS headers: a web page cannot read the answer.
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    await beacon!.close()
  })

  it('rejects a foreign Host header', async () => {
    const beacon = await startDiscoveryBeacon(3080, [0])
    expect(await rawGet(beacon!.port, 'evil.example')).toBe(403)
    await beacon!.close()
  })

  it('uses the reserved port range by default', () => {
    expect(BEACON_PORTS[0]).toBe(43189)
    expect(BEACON_PORTS.at(-1)).toBe(43198)
  })
})
