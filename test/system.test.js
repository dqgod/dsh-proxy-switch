import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSystemReader, desktopPolicy } from '../lib/system.js'
import { plan } from '../lib/policy.js'

test('启动时捕获代理，后续切换自定义代理不会污染系统模式', async () => {
  const env = {
    http_proxy: 'local.test:8080', HTTP_PROXY: 'other.test:80',
    HTTPS_PROXY: 'https://tls.test:8443', ALL_PROXY: 'socks5://fallback.test',
    NO_PROXY: 'LOCALHOST,*.test,10.0.0.0/8',
  }
  const read = createSystemReader({ platform: 'linux', env, desktop: () => assert.fail() })
  env.http_proxy = env.HTTPS_PROXY = 'http://custom.test:1234'
  const system = await read()
  assert.deepEqual(system, {
    http: 'http://local.test:8080', https: 'https://tls.test:8443', bypass: 'localhost,*.test', skipped: 1,
  })
  const config = { mode: 'system', enabled: true, providers: [], noProxy: 'example.net' }
  assert.equal(plan(config, system).bypass, 'example.net,localhost,*.test')
})

test('协议变量、ALL_PROXY 和 HTTP 回退按宿主优先级解析', async () => {
  const read = env => createSystemReader({ platform: 'linux', env })()
  assert.equal((await read({ HTTP_PROXY: 'a:80' })).https, 'http://a')
  assert.equal((await read({ HTTPS_PROXY: 'b:8080' })).http, undefined)
  const result = await read({ http_proxy: 'a:80', all_proxy: 'c:8000' })
  assert.equal(result.http, 'http://a')
  assert.equal(result.https, 'http://c:8000')
  assert.equal((await read({ https_proxy: ' ', HTTPS_PROXY: 'b:8080' })).https, 'http://b:8080')
})

test('没有代理时返回等待状态，缺少桌面工具也能正常启动', async () => {
  const env = {}
  const read = createSystemReader({ platform: 'linux', env, desktop: async () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  } })
  env.http_proxy = 'custom:8888'
  assert.equal(await read(), null)
  assert.equal(await desktopPolicy(async () => 'none'), null)
})

test('桌面手动代理保持协议差异并重新读取变化', async () => {
  const fields = { mode: 'manual', '.httphost': '::1', '.httpport': '8080',
    '.httpshost': 'gateway.test', '.httpsport': '7890', 'ignore-hosts': "['localhost', 'example.net']" }
  const read = createSystemReader({
    platform: 'linux', env: {}, desktop: () => desktopPolicy((group, key) => fields[group + key]),
  })
  assert.deepEqual(await read(), {
    http: 'http://[::1]:8080', https: 'http://gateway.test:7890', bypass: 'localhost,example.net', skipped: 0,
  })
  fields['.httpshost'] = ''
  assert.equal((await read()).https, 'http://[::1]:8080')
  fields.mode = 'none'
  assert.equal(await read(), null)
})

test('拒绝不支持的地址和认证代理，错误信息不包含凭据', async () => {
  for (const address of ['http://user:secret@proxy.test', 'socks5://proxy.test:1080']) {
    const read = createSystemReader({ platform: 'linux', env: { HTTP_PROXY: address } })
    await assert.rejects(read(), error => !/user|secret|proxy\.test/.test(error.message))
  }
  await assert.rejects(desktopPolicy(async () => 'auto'), /自动代理脚本/)
  await assert.rejects(desktopPolicy(async (_, key) => key === 'mode' ? 'manual' : 'true'), /认证/)
})
