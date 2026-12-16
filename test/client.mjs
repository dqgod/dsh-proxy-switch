// 使用 React 在 Node 中挂载两个插槽。依赖仅用于本测试。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { act, createElement } = require('react')
const { create } = require('react-test-renderer')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.document = { baseURI: 'https://localhost/harness/' }
let moduleInfo
globalThis.window = { __ModuleLoader__: { load: m => { moduleInfo = m } } }
await import('../lib/client.js')
assert.equal(moduleInfo.id, require('../package.json').name)
const plugin = moduleInfo.factory(require)
const components = new Map()
const listeners = new Set()
let snapshot = { status: 'loading' }
const form = {
  getSnapshot: () => snapshot,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  async set(key, value) { return this.mutate([{ path: [key], value }], snapshot.revision) },
  async mutate(ops, revision) {
    assert.equal(revision, snapshot.revision)
    const patch = Object.fromEntries(ops.map(({ path, value }) => [path[0], value]))
    publish({ ...snapshot.value, ...patch })
    return true
  },
}
function publish(value) {
  snapshot = { status: 'ready', writable: true, revision: (snapshot.revision ?? 0) + 1, value }
  for (const fn of [...listeners]) fn()
}
let fail = true
let sent
let applied = false
let via = { status: 200, ms: 90 }
let waitForProbe
globalThis.fetch = async (url, options) => {
  if (url.pathname.endsWith('/probe')) {
    assert.equal(options.method, 'POST')
    sent = JSON.parse(options.body)
    await waitForProbe
    return Response.json({ preview: !!sent.previewUrl, proxied: applied,
      via, direct: sent.compare && applied ? { error: '连接被重置', ms: 150 } : undefined })
  }
  assert.equal(url.pathname, '/harness/api/dsh-proxy-switch/status')
  return fail ? new Response(null, { status: 503 }) :
    Response.json({ state: 'active', url: 'http://local', proxied: true })
}
plugin.apply({
  configForms: { get(key) { assert.equal(key, 'dsh-proxy-switch'); return form } },
  slots: {
    inject: (_, register) => register(),
    register: (options, component) => components.set(options.name, component),
  },
})

let panel, header
const text = () => JSON.stringify(panel.toJSON())
const report = () => panel.root.findByType('output')
const line = () => report().findAllByType('span').map(s => s.children.join(''))
const input = props => panel.root.findByProps(props)
const button = label => panel.root.findAllByType('button').find(item => item.children.includes(label))
const click = element => act(async () => { assert.ok(!element.props.disabled); await element.props.onClick() })
const edit = (element, value) => act(async () => element.props.onChange({ target: { value } }))
try {
  await act(async () => {
    panel = create(createElement(components.get('settings.section')))
    header = create(createElement(components.get('conversation.session.header.utilities')))
  })
  assert.match(text(), /正在读取代理设置/)
  await act(async () => publish({ enabled: false, customUrl: '', noProxy: '', providers: [] }))
  assert.match(text(), /503/)
  assert.equal(panel.root.findByProps({ className: 'ps-diagnostics' }).type, 'section')
  const resultRow = report()
  assert.equal(button('系统代理'), undefined)
  assert.doesNotMatch(text(), /Windows|Ubuntu|Linux/)
  assert.equal(button('自定义地址'), undefined)
  await edit(input({ placeholder: '127.0.0.1:7890' }), 'socks://localhost')
  await click(button('保存并应用'))
  assert.equal(snapshot.value.customUrl, '')
  await edit(input({ placeholder: '127.0.0.1:7890' }), '127.0.0.1:7890')
  await edit(input({ placeholder: 'example.com, internal.test:8443' }), '192.168.0.*,127.0.0.1,localhost,192.168.1.*')
  await click(button('测试地址'))
  assert.equal(sent.previewUrl, '127.0.0.1:7890')
  assert.equal(sent.compare, false)
  assert.deepEqual(line(), ['连通'])
  assert.match(text(), /直连/)
  assert.doesNotMatch(text(), /HTTP 200|90 ms/)
  assert.equal(snapshot.value.customUrl, '')
  await click(button('＋ 添加规则'))
  await edit(input({ placeholder: 'deepseek-account' }), 'test')
  fail = false
  await click(button('保存并应用'))
  assert.equal(snapshot.value.customUrl, '127.0.0.1:7890')
  assert.equal(snapshot.value.noProxy, '192.168.0.*,127.0.0.1,localhost,192.168.1.*')
  assert.equal(snapshot.value.providers[0].provider, 'test')
  await click(header.root.findByType('button'))
  assert.equal(input({ role: 'switch' }).props.checked, true)
  await click(button('删除'))
  await click(header.root.findByType('button'))
  assert.ok(button('保存并应用').props.disabled)
  await click(button('重新载入'))
  assert.ok(button('删除'))
  await click(button('查看路由'))
  assert.match(text(), /当前走代理/)
  applied = true
  via = { status: 401, ms: 45 }
  await click(button('测试连接'))
  assert.equal(report().findByProps({ className: 'ps-ok' }).children[0], '连通')
  assert.doesNotMatch(text(), /HTTP 401|45 ms|鉴权/)
  await edit(input({ value: 'https://api.deepseek.com' }), 'https://www.google.com/path?q=private')
  const compare = panel.root.findByProps({ className: 'ps-compare' }).findByType('input')
  await act(async () => compare.props.onChange({ target: { checked: true } }))
  await click(button('测试连接'))
  assert.equal(sent.compare, true)
  assert.equal(sent.previewUrl, undefined)
  assert.equal(sent.origin, 'https://www.google.com')
  assert.deepEqual(line(), ['连通', '不通'])
  assert.equal(report().findByProps({ className: 'ps-fail' }).children[0], '不通')
  const gate = Promise.withResolvers()
  waitForProbe = gate.promise
  via = { error: '连接超时' }
  let running
  await act(async () => { running = button('测试连接').props.onClick() })
  assert.equal(report(), resultRow)
  assert.equal(button('测试连接').props['aria-disabled'], true)
  await act(async () => { gate.resolve(); await running })
  assert.equal(report(), resultRow)
  assert.deepEqual(line(), ['不通', '不通'])
  console.log('PASS 配置、共享开关、并发冲突、路由、连通状态和重复检测占位')
} finally {
  await act(async () => { panel?.unmount(); header?.unmount() })
  assert.equal(listeners.size, 0)
}
