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
globalThis.fetch = async url => {
  assert.equal(url.pathname, '/harness/api/dsh-proxy-switch/status')
  return fail ? new Response(null, { status: 503 }) :
    Response.json({ state: 'active', http: 'http://local', https: 'http://local', proxied: true })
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
  await act(async () => publish({ enabled: false, mode: 'system', customUrl: '', noProxy: '', providers: [] }))
  assert.match(text(), /503/)
  assert.ok(button('自定义地址'))
  await click(button('自定义地址'))
  await edit(input({ placeholder: '127.0.0.1:7890' }), 'socks://localhost')
  await click(button('保存并应用'))
  assert.equal(snapshot.value.mode, 'system')
  await edit(input({ placeholder: '127.0.0.1:7890' }), '127.0.0.1:7890')
  await click(button('＋ 添加规则'))
  await edit(input({ placeholder: 'deepseek-account' }), 'test')
  fail = false
  await click(button('保存并应用'))
  assert.equal(snapshot.value.customUrl, '127.0.0.1:7890')
  assert.equal(snapshot.value.providers[0].provider, 'test')
  await click(header.root.findByType('button'))
  assert.equal(input({ role: 'switch' }).props.checked, true)
  await click(button('删除'))
  await click(header.root.findByType('button'))
  assert.ok(button('保存并应用').props.disabled)
  await click(button('重新载入'))
  assert.ok(button('删除'))
  await click(button('检查'))
  assert.match(text(), /api.deepseek.com 走代理/)
  console.log('PASS 配置独立显示、校验、分流编辑、共享开关、并发冲突和路由检查')
} finally {
  await act(async () => { panel?.unmount(); header?.unmount() })
  assert.equal(listeners.size, 0)
}
