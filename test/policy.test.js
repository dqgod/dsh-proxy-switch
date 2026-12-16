import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bypassList, environment, plan, proxyUrl } from '../lib/policy.js'
import { createRouter } from '../lib/routes.js'

const config = {
  enabled: true, customUrl: 'test:88', noProxy: 'intranet.test', providers: [],
}

test('裸地址、IPv6、HTTPS 和标准端口', () => {
  assert.equal(proxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(proxyUrl('[::1]:8080'), 'http://[::1]:8080')
  assert.equal(proxyUrl('https://Proxy.Example:443/'), 'https://proxy.example')
})

test('拒绝无效地址、明文凭据和非 HTTP 代理', () => {
  for (const input of ['', 'user:pwd@host', 'socks5://host', 'https://a/b', 'a:65536', 'a:0', 'a#x', 'a?x'])
    assert.throws(() => proxyUrl(input), /HTTP/)
})

test('旧配置使用已保存的地址和直连名单，支持按提供商分流', () => {
  const p = plan({ ...config, mode: 'system', customUrl: 'test:99', providers: [
    { provider: 'one', mode: 'direct' }, { provider: 'two', mode: 'custom', url: 'https://two' },
  ] })
  assert.equal(p.bypass, 'intranet.test')
  assert.equal(p.url, 'http://test:99')
  assert.deepEqual(p.routes, [['one', null], ['two', 'https://two']])
  assert.deepEqual(environment(p.url, p.bypass).get('HTTPS_PROXY'), { value: 'http://test:99' })
})

test('末段通配符完整覆盖两个局域网网段，保持边界和去重', () => {
  const hosts = bypassList('192.168.0.*,127.0.0.1,localhost,192.168.1.*,192.168.0.1').split(',')
  assert.equal(hosts.length, 514)
  assert.ok(hosts.includes('192.168.0.0') && hosts.includes('192.168.1.255'))
  assert.ok(!hosts.includes('192.168.10.1') && !hosts.includes('192.168.2.1'))
  assert.throws(() => bypassList('192.168.999.*'))
  assert.throws(() => bypassList('192.168.1.*,192.168.2.*,192.168.3.*,192.168.4.*,192.168.5.*'))
})

test('名单去重，拒绝 CIDR、重复提供商和空白 ID', () => {
  assert.equal(bypassList('ABC; abc，*.d.test:123\n[::1]'), 'abc,*.d.test:123,[::1]')
  assert.throws(() => bypassList('10.0.0.0/8'))
  for (const ids of [['a', ' a '], [' ']]) {
    const providers = ids.map(provider => ({ provider, mode: 'direct' }))
    assert.throws(() => plan({ ...config, providers }))
  }
})

test('并发开关按顺序提交，同一策略复用，关闭后恢复一次', async () => {
  const events = []
  const router = createRouter({
    async install(env) {
      events.push(env.get('HTTP_PROXY').value)
      return async () => { events.push('restore') }
    },
  })
  await Promise.all([router.refresh(config), router.refresh(config), router.refresh({ enabled: false })])
  assert.equal((await router.status()).state, 'off')
  await router.close()
  assert.deepEqual(events, ['http://test:88', 'restore'])
})

test('没有地址时不接管，修正后可以重新启用，卸载时还原', async () => {
  let installed = false
  const router = createRouter({
    async install() {
      installed = true
      return async () => { installed = false }
    },
  })
  await router.refresh({ ...config, customUrl: '' })
  assert.equal((await router.status()).state, 'error')
  assert.equal(installed, false)
  await router.refresh(config)
  assert.equal(installed, true)
  await router.close()
  assert.equal(installed, false)
})
