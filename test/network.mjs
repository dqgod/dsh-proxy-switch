// 本地假代理只记录 CONNECT 目标，然后拒绝连接。无需真实模型或公网代理。
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createRouter } from '../lib/routes.js'
import { probeHandler } from '../lib/probe.js'
import { environment } from '../lib/policy.js'

const fromHost = createRequire(resolve(process.argv[2]))
const { installProxyFromEnvironment, createRouteDispatcher, proxyRouteFor } =
  fromHost('@deepseek-ai/dsh-http-proxy')
const undici = createRequire(fromHost.resolve('@deepseek-ai/dsh-http-proxy'))('undici')
const { getGlobalDispatcher, setGlobalDispatcher } = undici

async function proxy() {
  const requests = []
  const server = createServer()
  server.on('connect', (req, socket) => {
    requests.push(req.url)
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, requests, url: 'http://127.0.0.1:' + server.address().port }
}

const original = getGlobalDispatcher()
const previous = process.env.HTTPS_PROXY
const main = await proxy()
const special = await proxy()
const router = createRouter({
  install: installProxyFromEnvironment, createDispatcher: createRouteDispatcher,
  getGlobal: getGlobalDispatcher, setGlobal: setGlobalDispatcher,
})
const config = {
  enabled: true, customUrl: main.url, noProxy: 'excluded.invalid',
  providers: [
    { provider: 'one', mode: 'custom', url: special.url },
    { provider: 'two', mode: 'direct' },
  ],
}
async function* request(host) {
  await Promise.resolve()
  await assert.rejects(fetch('https://' + host + '.invalid', { signal: AbortSignal.timeout(3000) }))
  yield host
}
async function consume(provider, target) {
  const stream = router.stream(provider, () => request(target))
  for await (const item of stream) assert.equal(item, target)
}
try {
  await router.refresh(config)
  assert.equal((await router.status()).state, 'active')
  assert.equal(proxyRouteFor(new URL('https://example.org')).proxied, true)
  assert.equal(process.env.HTTPS_PROXY, main.url)
  const installed = getGlobalDispatcher()
  await router.refresh(config)
  assert.equal(getGlobalDispatcher(), installed)
  await Promise.all([
    consume('one', 'special'), consume('two', 'direct'),
    consume('other', 'default'), consume('one', 'excluded'),
  ])
  assert.deepEqual(special.requests, ['special.invalid:443'])
  assert.deepEqual(main.requests, ['default.invalid:443'])
  const handle = probeHandler({
    transport: () => undici, routeFor: proxyRouteFor, runtime: router.status,
  })
  async function check(previewUrl) {
    const request = new Request('http://localhost/api/dsh-proxy-switch/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ origin: 'https://test.invalid', previewUrl }),
    })
    return (await handle(request)).json()
  }
  const active = await check()
  assert.equal(active.proxied, true)
  assert.match(active.via.error, /403/)
  assert.equal(main.requests.at(-1), 'test.invalid:443')
  assert.equal((await check(special.url)).preview, true)
  assert.equal(special.requests.at(-1), 'test.invalid:443')
  assert.equal(getGlobalDispatcher(), installed)
  await router.refresh({ enabled: false })
  assert.equal((await check()).proxied, false)
  assert.equal(main.requests.length, 2)
  const undoLaunch = await installProxyFromEnvironment(environment(special.url, 'skip.invalid'), assert.fail)
  try {
    await router.refresh(config)
    assert.equal((await check()).proxied, true)
    assert.equal(main.requests.length, 3)
    await router.refresh({ enabled: false })
    assert.equal((await check()).proxied, true)
    assert.equal(special.requests.length, 3)
    assert.equal(process.env.HTTPS_PROXY, special.url)
    assert.equal(proxyRouteFor(new URL('https://skip.invalid')).proxied, false)
  } finally {
    await router.close()
    await undoLaunch()
  }
  assert.equal(getGlobalDispatcher(), original)
  assert.equal(process.env.HTTPS_PROXY, previous)
  console.log('PASS 并发模型分流、全局代理、直连、幂等更新和环境恢复')
} finally {
  await router.close()
  main.server.close()
  special.server.close()
}
