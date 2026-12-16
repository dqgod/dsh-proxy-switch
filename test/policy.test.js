import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bypassList, environment, plan, proxyUrl, windowsPolicy } from '../lib/policy.js'
import { createRouter } from '../lib/routes.js'

const config = {
  enabled: true, mode: 'system', noProxy: 'intranet.test', providers: [],
}
const registry = (server, enabled = 1) => [
  'ProxyEnable   REG_DWORD  0x' + enabled,
  'ProxyServer   REG_SZ     ' + server,
  'ProxyOverride REG_SZ     *.test;localhost;<local>;10.*',
].join('\r\n')

test('裸地址、IPv6、HTTPS 和标准端口', () => {
  assert.equal(proxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(proxyUrl('[::1]:8080'), 'http://[::1]:8080')
  assert.equal(proxyUrl('https://Proxy.Example:443/'), 'https://proxy.example')
})

test('拒绝无效地址、明文凭据和非 HTTP 代理', () => {
  for (const input of ['', 'user:pwd@host', 'socks5://host', 'https://a/b', 'a:65536', 'a:0', 'a#x', 'a?x'])
    assert.throws(() => proxyUrl(input), /HTTP/)
})

test('注册表支持分协议代理，明确报告不能映射到 NO_PROXY 的项', () => {
  const sys = windowsPolicy(registry('http=a:8080;https=b:443;socks=c:1080'))
  const p = plan(config, sys)
  assert.equal(p.http, 'http://a:8080')
  assert.equal(p.https, 'http://b:443')
  assert.equal(p.skipped, 2)
  assert.equal(p.bypass, 'intranet.test,*.test,localhost')
})

test('Windows 系统代理关闭或不可用时不误报接管', () => {
  assert.equal(windowsPolicy(registry('a:8080', 0)), null)
  assert.equal(plan(config, null).state, 'waiting')
  assert.throws(() => windowsPolicy(registry('socks=proxy.test:1080')))
  assert.equal(windowsPolicy(registry('a:8080')).https, 'http://a:8080')
})

test('自定义模式不合并系统直连规则，支持按提供商分流', () => {
  const p = plan({ ...config, mode: 'custom', customUrl: 'test:99', providers: [
    { provider: 'one', mode: 'direct' }, { provider: 'two', mode: 'custom', url: 'https://two' },
  ] }, windowsPolicy(registry('a:8080')))
  assert.equal(p.bypass, 'intranet.test')
  assert.deepEqual(p.routes, [['one', null], ['two', 'https://two']])
  assert.deepEqual(environment(p.http, p.https, p.bypass).get('HTTPS_PROXY'), { value: 'http://test:99' })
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
    assert.throws(() => plan({ ...config, providers }, windowsPolicy(registry('a:8080'))))
  }
})

test('并发开关按顺序提交，同一策略复用，关闭后恢复一次', async () => {
  const events = []
  const router = createRouter({
    readSystem: async () => windowsPolicy(registry('test:88')),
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

test('卸载时忽略晚到的系统检测结果', async () => {
  const gate = Promise.withResolvers()
  let installed = false
  const router = createRouter({
    readSystem: () => gate.promise,
    async install() { installed = true },
  })
  void router.refresh(config)
  await Promise.resolve()
  const done = router.close()
  gate.resolve(windowsPolicy(registry('test:88')))
  await done
  assert.equal(installed, false)
})

test('读取系统代理失败时报告错误，恢复后可以重新应用', async () => {
  let failed = true
  const router = createRouter({
    async readSystem() {
      if (failed) throw new Error('检测失败')
      return windowsPolicy(registry('proxy:99'))
    },
    async install() { return async () => {} },
  })
  await router.refresh(config)
  assert.equal((await router.status()).state, 'error')
  failed = false
  await router.refresh(config)
  assert.equal((await router.status()).state, 'active')
  await router.close()
})
