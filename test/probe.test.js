import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeHandler } from '../lib/probe.js'

function fixture() {
  const state = { state: 'off' }
  const calls = []
  const active = {}
  let closed = 0
  class Agent {
    async destroy() { closed++ }
  }
  const transport = {
    Agent,
    ProxyAgent: class extends Agent { constructor(url) { super(); this.proxy = url } },
    async fetch(url, options) {
      calls.push({ url, ...options })
      return { status: 401 }
    },
  }
  const proxy = 'http://127.0.0.1:7890'
  const handle = probeHandler({
    transport: () => transport,
    runtime: async () => state,
    readSystem: async () => null,
    routeFor: url => state.state === 'active' && url.hostname !== 'bypass.test'
      ? { proxied: true, proxy, dispatcher: active } : { proxied: false },
  })
  function probe(overrides = {}) {
    return handle(new Request('http://localhost/api/dsh-proxy-switch/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ origin: 'https://example.org', mode: 'custom', customUrl: proxy, ...overrides }),
    }))
  }
  return { state, probe, calls, active, closed: () => closed }
}

test('仅检测表单地址时不发送直连请求或改变全局状态', async () => {
  const f = fixture()
  const result = await (await f.probe()).json()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'HEAD')
  assert.equal(f.calls[0].redirect, 'manual')
  assert.equal(f.calls[0].credentials, 'omit')
  assert.equal(f.calls[0].dispatcher.proxy, result.proxy)
  assert.equal(result.applied, false)
  assert.equal(result.via.status, 401)
  assert.equal(f.closed(), 1)
  assert.equal(f.state.state, 'off')
})

test('生效时复用实际调度器，只有显式勾选才额外直连', async () => {
  const f = fixture()
  f.state.state = 'active'
  const result = await (await f.probe({ compare: true })).json()
  assert.equal(result.applied, true)
  assert.equal(f.calls[0].dispatcher, f.active)
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].dispatcher.proxy, undefined)
  assert.equal(result.direct.status, 401)
  assert.equal(f.closed(), 1)
  const bypass = await (await f.probe({ origin: 'https://bypass.test' })).json()
  assert.equal(bypass.applied, false)
  assert.equal(bypass.proxied, false)
})

test('拒绝含凭据、非 HTTPS、非标准端口、路径和本机目标，系统关闭时不回落直连', async () => {
  const f = fixture()
  for (const origin of ['http://example.org', 'https://example.org:8080', 'https://example.org/path',
    'https://user:pass@example.org', 'https://localhost', 'https://127.0.0.1', 'https://[::1]']) {
    assert.equal((await f.probe({ origin })).status, 400)
  }
  assert.equal((await f.probe({ customUrl: 'user:pass@proxy.test' })).status, 400)
  assert.equal((await f.probe({ mode: 'system' })).status, 400)
  assert.equal(f.calls.length, 0)
})
