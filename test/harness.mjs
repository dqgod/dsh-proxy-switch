// 用独立 DSH_HOME 启动实际的 0.3 宿主，启动令牌与 Cookie 仅在内存中使用。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

const cli = resolve(process.argv[2])
const Schema = createRequire(cli)('@deepseek-ai/schemastery')
const home = mkdtempSync(join(tmpdir(), 'dsh-switch-check-'))
const env = { ...process.env, DSH_HOME: home, NO_PROXY: 'localhost,127.0.0.1' }
for (const key of Object.keys(env)) if (/^(http|https|all)_proxy$/i.test(key) || key === 'no_proxy') delete env[key]
const id = 'dsh-proxy-switch'
const pkg = '@dqgod/' + id
const profile = join(home, 'profiles/web')
const target = join(profile, 'node_modules', pkg)
let child
async function start() {
  child = spawn(process.execPath, [cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
    { env, cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const capture = chunk => { output = (output + chunk).slice(-10000) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  for (let i = 0; i < 900; i++) {
    await sleep(100)
    const address = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?[^\s\x1b]+/)
    if (address) {
      const url = new URL(address[0])
      const response = await fetch(url, { redirect: 'manual' })
      assert.equal(response.status, 303)
      const cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
      const index = await (await fetch(url.origin, { headers: { cookie } })).text()
      const bundle = [...index.matchAll(/href="(plugins\/[^"]+)"/g)]
        .find(m => m[1].includes(pkg + '/client.js'))
      assert.ok(bundle, '启动页未包含插件客户端')
      const asset = await fetch(new URL(bundle[1].replaceAll('&amp;', '&'), url.origin), { headers: { cookie } })
      assert.equal(asset.status, 200)
      const source = await asset.text()
      assert.ok(source.includes('dq-switch'))
      new Function(source) // 仅检查宿主拼接后的脚本语法
      const send = (path, options) => fetch(url.origin + '/api/' + path, {
        ...options, headers: { cookie, 'content-type': 'application/json' },
      })
      const rpc = async (method, args = {}) => {
        const res = await send(method, { method: 'POST', body: JSON.stringify({
          type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args },
        }) })
        assert.equal(res.status, 200)
        return (await res.json()).result
      }
      const status = async (origin = 'https://example.org') => {
        const res = await send(id + '/status?origin=' + encodeURIComponent(origin))
        if (res.status !== 200) report()
        assert.equal(res.status, 200)
        return res.json()
      }
      const describe = async () => {
        const result = await rpc('settings/describe')
        assert.ok(result.ok, result.error?.message)
        const row = result.value.namespaces.find(item => item.ns === id)
        if (!row) report()
        assert.ok(row, '宿主未注册配置')
        const validate = new Schema(row.schema)
        validate(row.value)
        return row
      }
      const mutate = (revision, patch) => rpc('settings/mutate', { ns: id, expectedRevision: revision,
        ops: Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value })),
      })
      const anonymous = await fetch(url.origin + '/api/' + id + '/status')
      assert.equal(anonymous.status, 401)
      const probe = (params) => send(id + '/probe', { method: 'POST', body: JSON.stringify(params) })
      const denied = await fetch(url.origin + '/api/' + id + '/probe', { method: 'POST' })
      assert.equal(denied.status, 401)
      assert.equal((await probe({ origin: 'https://localhost' })).status, 400)
      return { describe, mutate, status, probe }
    }
    if (child.exitCode !== null) break
  }
  report()
  throw new Error('Harness failed to start')
  function report() {
    console.error(output.split('\n').filter(line => /error|switch|failed|warn/i.test(line) &&
      !/token|cookie|secret|credential|https?:/i.test(line)).slice(-16).join('\n'))
  }
}
async function stop() {
  if (child && child.exitCode == null && child.signalCode == null) {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
}

try {
  execFileSync(process.execPath, [cli, 'web', '--help'], { env, cwd: home, windowsHide: true })
  if (process.argv.includes('--from-github')) {
    execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', 'github:dqgod/dsh-proxy-switch'],
      { env, cwd: home, windowsHide: true, stdio: 'inherit', timeout: 150000 })
  } else {
    const file = join(profile, 'package.json')
    const manifest = JSON.parse(readFileSync(file))
    manifest.dsh.profile.bundles.push(pkg)
    manifest.dependencies[pkg] = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'))).version
    writeFileSync(file, JSON.stringify(manifest, null, 2))
    for (const name of ['package.json', 'cordis.patch.yml', 'lib'])
      cpSync(join(import.meta.dirname, '..', name), join(target, name), { recursive: true })
  }

  // 模拟旧版保存过来源字段的 profile。
  writeFileSync(join(profile, 'cordis.patch.yml'),
    '- id: dsh-proxy-switch\n  name: "@dqgod/dsh-proxy-switch"\n  config:\n    mode: system\n    customUrl: "127.0.0.1:17890"\n')
  let api = await start()
  const original = await api.describe()
  assert.equal(original.value.customUrl, '127.0.0.1:17890')
  assert.equal('mode' in original.value, false)
  assert.equal(original.value.enabled, false)
  assert.equal((await api.status()).state, 'off')
  console.log('PASS 原生配置读取、状态接口和未登录拒绝')
  const saved = await api.mutate(original.revision, {
    enabled: true, customUrl: '127.0.0.1:17890',
    noProxy: 'example.net,192.168.0.*,127.0.0.1,localhost,192.168.1.*',
    providers: [{ provider: 'test-provider', mode: 'direct', url: '' }],
  })
  assert.ok(saved.ok, saved.error?.message)
  assert.equal((await api.status()).proxied, true)
  assert.equal((await api.status('https://api.example.net')).proxied, false)
  assert.equal((await api.status('http://127.0.0.1')).proxied, false)
  assert.equal((await api.status('http://192.168.0.42')).proxied, false)
  assert.equal((await api.status('http://192.168.1.255')).proxied, false)
  assert.equal((await api.status('http://192.168.10.1')).proxied, true)
  const probe = await api.probe({ origin: 'https://example.invalid' })
  assert.equal(probe.status, 200)
  const measured = await probe.json()
  assert.equal(measured.proxied, true)
  assert.equal(measured.preview, false)
  assert.ok(measured.via.error, '代理失败必须独立于路由判定')
  assert.equal(measured.direct, undefined)
  assert.equal((await api.mutate(original.revision, { enabled: false })).ok, false)
  console.log('PASS 修改即时生效、域名直连、回环直连、拒绝旧版本写入')
  await stop()
  api = await start()
  const reread = await api.describe()
  assert.ok(reread.value.noProxy.includes('192.168.0.*'))
  assert.equal(reread.value.providers[0].provider, 'test-provider')
  assert.equal((await api.status()).proxied, true)
  assert.equal((await api.mutate(reread.revision, { enabled: false })).ok, true)
  assert.equal((await api.status()).proxied, false)
  console.log('PASS 重启恢复与关闭回滚')
  if (process.platform === 'linux') {
    await stop()
    env.http_proxy = 'http://127.0.0.1:17892'
    env.NO_PROXY = 'localhost,127.0.0.1,skip.test'
    api = await start()
    const change = async patch => {
      const saved = await api.mutate((await api.describe()).revision, patch)
      assert.ok(saved.ok, saved.error?.message)
    }
    assert.equal((await api.status()).proxied, true)
    assert.equal((await api.status('https://skip.test')).proxied, false)
    await change({ enabled: true })
    assert.equal((await api.status()).url, 'http://127.0.0.1:17890')
    assert.equal((await api.status('https://skip.test')).proxied, true)
    assert.equal((await api.status('https://example.net')).proxied, false)
    await change({ enabled: false })
    assert.equal((await api.status()).state, 'off')
    assert.equal((await api.status('https://example.net')).proxied, true)
    assert.equal((await api.status('https://skip.test')).proxied, false)
    console.log('PASS 自定义代理关闭后恢复启动时的 http_proxy 和 NO_PROXY')
  }
} finally {
  await stop()
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
}
