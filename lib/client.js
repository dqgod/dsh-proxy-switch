window.__ModuleLoader__.load({
  id: '@dqgod/dsh-proxy-switch',
  factory(require) {
    const { createElement: h, Fragment, useState, useEffect, useRef, useSyncExternalStore } = require('react')
    const id = 'dsh-proxy-switch'

    function useConfig(form) {
      return useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
    }

    async function status(origin = '', signal) {
      const url = new URL('api/dsh-proxy-switch/status', document.baseURI)
      if (origin) url.searchParams.set('origin', origin)
      const response = await fetch(url, { cache: 'no-store', signal })
      if (!response.ok) throw new Error('读取路由状态失败（HTTP ' + response.status + '）')
      return response.json()
    }

    function Header({ form }) {
      const { value, writable, status: state } = useConfig(form)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(false)
      if (state !== 'ready') return null
      async function toggle() {
        setBusy(true)
        try {
          setError(!await form.set('enabled', !value.enabled))
        } catch { setError(true) } finally { setBusy(false) }
      }
      return h('button', {
        type: 'button', onClick: toggle, disabled: busy || !writable,
        title: error ? '切换失败，请重试' : '切换整个 Harness 的代理规则',
        'aria-pressed': value.enabled,
        style: {
          font: 'inherit', fontSize: 12, padding: '3px 9px', borderRadius: 20,
          border: '1px solid currentColor', whiteSpace: 'nowrap', background: 'transparent',
          cursor: 'pointer', color: value.enabled ? 'var(--dsw-alias-label-primary, inherit)' : 'inherit',
        },
      }, h('span', { style: { color: value.enabled ? '#16a982' : '#999' } }, '● '),
      error ? '切换失败' : busy ? '切换中' : value.enabled ? '代理开' : '代理关')
    }

    function validAddress(input) {
      const raw = input.trim()
      const url = URL.parse(raw.includes('://') ? raw : 'http://' + raw)
      return url && ['http:', 'https:'].includes(url.protocol) && url.port !== '0' &&
        !/[\s@?#\\]/.test(raw) && !url.username && !url.password && url.pathname === '/'
    }

    function validate(value) {
      const ids = new Set()
      const addresses = value.mode === 'custom' ? [value.customUrl] : []
      for (const item of value.providers) {
        const key = item.provider.trim()
        if (!key || ids.has(key)) return '请填写唯一的提供商 ID。'
        ids.add(key)
        if (item.mode === 'custom') addresses.push(item.url)
      }
      if (!addresses.every(validAddress)) return '请填写 HTTP(S) 代理地址，不含账号、密码、路径或参数。'
      let ranges = 0
      const items = value.noProxy.split(/[,;\s，]+/).filter(Boolean)
      for (const item of new Set(items)) {
        if (item === '*') continue
        if (/^(?:\d{1,3}\.){3}\*$/.test(item)) {
          if (item.slice(0, -1).split('.').some(part => Number(part) > 255 || /^0\d/.test(part)))
            return '请检查 IPv4 网段中的数字。'
          if (++ranges > 4) return '直连名单最多支持 4 个末段通配网段。'
        } else if (!/^(?:(?:\*?\.)?[\w.-]+|\[[a-f0-9:]+\]|::1)(?::\d{1,5})?$/i.test(item))
          return '直连名单第 ' + (items.indexOf(item) + 1) + ' 项格式有误，网段请填写 192.168.0.* 这样的格式。'
      }
    }

    function button(text, onClick, options = {}) {
      return h('button', { type: 'button', onClick, ...options }, text)
    }

    function field(text, attributes, update) {
      return h('label', { className: 'ps-field' }, text,
        h('input', { spellCheck: false, autoComplete: 'off', ...attributes,
          onChange: e => update(e.target.value) }))
    }

    function connectivity(result) {
      const connected = Number.isInteger(result.status) && !result.error
      return h('span', { className: connected ? 'ps-ok' : 'ps-fail' }, connected ? '连通' : '不通')
    }

    function Report({ result }) {
      if (typeof result === 'string') return result
      const { applied, via, direct, proxied } = result
      const route = applied ? '走代理' : proxied ? '走其他代理' : '直连'
      return h(Fragment, null, (direct || !applied) && '代理', connectivity(via),
        direct && ' · 直连', direct && connectivity(direct), ' · 当前', route)
    }

    function Diagnostics({ revision, value, draft }) {
      const [target, setTarget] = useState('https://api.deepseek.com')
      const [answer, setAnswer] = useState('')
      const [busy, setBusy] = useState(false)
      const [compare, setCompare] = useState(false)
      const pending = useRef(null)
      useEffect(() => {
        setAnswer('')
        setBusy(false)
        return () => pending.current?.abort()
      }, [revision, value, compare, target])

      async function check(probe) {
        if (busy) return
        const url = URL.parse(target.trim())
        if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          return setAnswer('请输入不含用户名和密码的完整网址。')
        if (probe && value.mode === 'custom' && !validAddress(value.customUrl))
          return setAnswer('请先填写有效的 HTTP(S) 代理地址。')
        const controller = new AbortController()
        pending.current = controller
        setBusy(true)
        setAnswer(probe ? '正在检测…' : '正在查看路由…')
        try {
          if (!probe) {
            const result = await status(url.origin, controller.signal)
            if (!controller.signal.aborted) setAnswer(result.proxied ? '当前走代理' : '当前直连')
            return
          }
          const response = await fetch(new URL('api/dsh-proxy-switch/probe', document.baseURI), {
            method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ origin: url.origin, mode: value.mode, compare,
              customUrl: value.mode === 'custom' ? value.customUrl.trim() : undefined }),
          })
          const result = await response.json()
          if (!controller.signal.aborted) setAnswer(response.ok ? result : result.error || '检测失败。')
        } catch {
          if (!controller.signal.aborted) setAnswer('请求失败，请检查宿主连接和插件版本。')
        } finally {
          if (!controller.signal.aborted) setBusy(false)
        }
      }
      return h('section', { className: 'ps-diagnostics', 'aria-label': '代理检测与路由' },
        h('div', { className: 'ps-heading' },
          h('h4', null, '代理检测与路由'),
          h('label', { className: 'ps-compare' },
            h('input', { type: 'checkbox', checked: compare, disabled: busy,
              onChange: e => setCompare(e.target.checked) }), '同时测试直连')),
        h('div', { className: 'ps-row' },
          field('目标网址', { value: target, disabled: busy }, setTarget),
          button('查看路由', () => check(false), { 'aria-disabled': busy, title: '只查看当前规则，不访问网站' }),
          button('测试代理', () => check(true), {
            'aria-disabled': busy, className: 'ps-save', title: '通过所选代理访问 HTTPS 网站根地址',
          })),
        h('output', { className: 'ps-report', 'aria-live': 'polite', 'aria-atomic': true },
          h(Report, { result: answer || (draft ? '将测试未保存的代理地址。' : '') })))
    }

    function runtimeText(runtime) {
      if (!runtime) return '正在读取路由…'
      if (runtime.message) return runtime.message
      if (runtime.state === 'off') return '已恢复 Harness 启动时的网络设置'
      if (runtime.state === 'waiting') return '系统代理已关闭，沿用宿主原有策略。每 30 秒重新检测。'
      const text = runtime.http === runtime.https ? runtime.http :
        'HTTP ' + (runtime.http || '直连') + ' · HTTPS ' + runtime.https
      return '当前代理  ' + text + (runtime.skipped ? ' · 系统直连名单有 ' + runtime.skipped + ' 项无法转换' : '')
    }

    function Panel({ form }) {
      const snapshot = useConfig(form)
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      const [runtime, setRuntime] = useState(null)
      const [refresh, setRefresh] = useState(0)
      useEffect(() => {
        if (snapshot.status !== 'ready') return
        const controller = new AbortController()
        const load = async () => {
          try {
            const next = await status('', controller.signal)
            if (!controller.signal.aborted) setRuntime(next)
          } catch (error) {
            if (!controller.signal.aborted) setRuntime({ message: error.message })
          }
        }
        void load()
        const timer = setInterval(load, 30000)
        return () => { clearInterval(timer); controller.abort() }
      }, [snapshot.status, snapshot.revision, refresh])

      if (snapshot.status !== 'ready') return h('p', { role: 'status' },
        snapshot.status === 'loading' ? '正在读取代理设置…' : '未找到 dsh-proxy-switch 设置。请在插件页检查宿主插件是否启用。')
      const value = draft?.value || snapshot.value
      const stale = draft && draft.revision !== snapshot.revision
      const locked = !snapshot.writable || busy
      const edit = patch => {
        setNotice('')
        setDraft({ revision: draft?.revision ?? snapshot.revision, value: { ...value, ...patch } })
      }
      const updateRule = (index, patch) => edit({
        providers: value.providers.map((row, i) => i === index ? { ...row, ...patch } : row),
      })
      async function save() {
        const problem = validate(value)
        if (problem) return setNotice(problem)
        setBusy(true)
        try {
          const clean = {
            ...value, customUrl: validAddress(value.customUrl) ? value.customUrl.trim() : '',
            providers: value.providers.map(row => ({
              ...row, provider: row.provider.trim(), url: row.mode === 'custom' ? row.url.trim() : '',
            })),
          }
          const ok = await form.mutate(Object.entries(clean).map(([key, v]) =>
            ({ op: 'set', path: [key], value: v })), draft.revision)
          if (!ok) return setNotice('保存被拒绝，请重新载入配置。')
          setDraft(null)
          setNotice('已保存')
          setRefresh(n => n + 1)
        } catch { setNotice('保存失败，请检查宿主连接。') } finally { setBusy(false) }
      }
      const address = (raw, update) => field('代理地址', { value: raw, placeholder: '127.0.0.1:7890' }, update)
      return h('section', { className: 'dq-switch' },
        h('style', null, styles),
        h('div', { className: 'ps-row' },
          h('h3', null, '网络代理'),
          h('label', { className: 'ps-toggle' }, value.enabled ? '已开启' : '已关闭',
            h('input', { type: 'checkbox', role: 'switch', checked: value.enabled, disabled: locked,
              'aria-label': '启用代理', onChange: e => edit({ enabled: e.target.checked }) }))),
        h('p', { className: 'ps-runtime', role: 'status' }, runtimeText(runtime)),
        h('fieldset', { disabled: locked },
          h('div', { className: 'ps-modes' },
            ...[['system', 'Windows 系统代理'], ['custom', '自定义地址']].map(([key, label]) =>
              button(label, () => edit({ mode: key }), { key, 'aria-pressed': value.mode === key }))),
          value.mode === 'custom' ? address(value.customUrl, customUrl => edit({ customUrl })) :
            h('p', null, '跟随 Windows 手动代理和可识别的直连名单，每 30 秒检查一次。'),
          field('直连名单', { value: value.noProxy, placeholder: 'example.com, internal.test:8443' },
            noProxy => edit({ noProxy })),
          h('p', null, '用逗号分隔域名、IP 或网段（如 192.168.0.*）。本机回环地址始终直连。'),
          h('details', null,
            h('summary', null, '模型提供商分流 · ' + value.providers.length),
            h('p', null, '按提供商 ID 匹配模型流请求。未列出的提供商沿用全局代理。'),
            h('datalist', { id: 'dq-providers' },
              ...Array.from(new Set(runtime?.providers || [])).map(key => h('option', { key, value: key }))),
            ...value.providers.map((row, i) => h('div', { className: 'ps-rule', key: i },
              h('div', { className: 'ps-row' },
                field('提供商 ID', { list: 'dq-providers', value: row.provider, placeholder: 'deepseek-account' },
                  provider => updateRule(i, { provider })),
                h('select', { 'aria-label': '分流模式', value: row.mode, onChange: e => updateRule(i, { mode: e.target.value }) },
                  h('option', { value: 'direct' }, '直连'), h('option', { value: 'custom' }, '单独代理')),
                button('删除', () => edit({ providers: value.providers.filter((_, n) => n !== i) }))),
              row.mode === 'custom' && address(row.url, url => updateRule(i, { url })))),
            button('＋ 添加规则', () => edit({ providers: [...value.providers, { provider: '', mode: 'direct', url: '' }] })))),
        h('div', { className: 'ps-row ps-actions' },
          h('span', { role: 'status' }, stale ? '配置已在其他位置更改，请重新载入。' :
            !snapshot.writable ? '当前配置为只读' : notice || (draft ? '尚未保存' : '')),
          button(stale ? '重新载入' : '撤销', () => { setDraft(null); setNotice('') }, { disabled: !draft || busy }),
          button(busy ? '保存中…' : '保存并应用', save,
            { className: 'ps-save', disabled: !draft || locked || Boolean(stale) })),
        h(Diagnostics, { revision: snapshot.revision, value, draft: Boolean(draft) }))
    }

    const styles = `
      .dq-switch { color:var(--dsw-alias-label-primary,inherit); font-size:13px; line-height:1.55; padding:4px 2px 16px; }
      .dq-switch * { box-sizing:border-box }
      .dq-switch h3 { margin:0; flex:1; font-size:16px; font-weight:600 }
      .dq-switch p { margin:6px 0 13px; font-size:12px; color:var(--dsw-alias-label-secondary,inherit) }
      .dq-switch .ps-runtime { overflow-wrap:anywhere; margin:8px 0 16px }
      .dq-switch :is(button,select,.ps-field input) { color:inherit; background:transparent; border:1px solid color-mix(in srgb,currentColor 19%,transparent); border-radius:8px; min-height:33px; padding:6px 10px; font:inherit }
      .dq-switch :is(button,select,summary) { cursor:pointer }
      .dq-switch :is(button,select):hover:enabled { background:color-mix(in srgb,currentColor 7%,transparent) }
      .dq-switch :disabled, .dq-switch [aria-disabled=true] { cursor:default; opacity:.55 }
      .dq-switch option { color:CanvasText; background:Canvas }
      .dq-switch fieldset { margin:0; padding:0; min-width:0; border:none }
      .dq-switch .ps-field { display:grid; gap:5px; flex:1; min-width:120px; margin-top:10px }
      .dq-switch .ps-field input { width:100%; min-width:0 }
      .dq-switch .ps-row { display:flex; gap:8px; align-items:end; flex-wrap:wrap }
      .dq-switch .ps-toggle { display:flex; align-items:center; gap:8px; cursor:pointer }
      .dq-switch [role=switch] { appearance:none; margin:0; padding:3px; cursor:pointer; border-radius:14px; width:35px; background:#8a929f }
      .dq-switch [role=switch]:checked { background:#10765e }
      .dq-switch [role=switch]::before { display:block; content:""; background:white; border-radius:50%; width:15px; height:15px }
      .dq-switch [role=switch]:checked::before { transform:translateX(14px) }
      .dq-switch .ps-modes { display:flex; padding:3px; background:color-mix(in srgb,currentColor 6%,transparent); border-radius:10px }
      .dq-switch .ps-modes button { flex:1; border-color:transparent }
      .dq-switch .ps-modes button[aria-pressed=true] { background:var(--dsw-alias-bg-layer-2,Canvas); color:var(--dsw-alias-label-primary,CanvasText); box-shadow:0 1px 4px #0002; font-weight:550 }
      .dq-switch details, .dq-switch .ps-diagnostics { border-top:1px solid color-mix(in srgb,currentColor 12%,transparent); padding:12px 0 }
      .dq-switch summary, .dq-switch h4 { margin:0; font-size:inherit; font-weight:550 }
      .dq-switch .ps-rule { margin-bottom:10px; padding:0 12px 12px; border-radius:10px; background:color-mix(in srgb,currentColor 4%,transparent) }
      .dq-switch .ps-actions { align-items:center; margin:6px 0 16px }
      .dq-switch .ps-actions span { flex:1; font-size:12px }
      .dq-switch button.ps-save { background:#245fca; color:white }
      .dq-switch button.ps-save:hover:enabled { background:#1e50af }
      .dq-switch .ps-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap }
      .dq-switch .ps-diagnostics { container-type:inline-size }
      @container (max-width:360px) {
        .dq-switch .ps-diagnostics .ps-field { flex-basis:100% }
        .dq-switch .ps-diagnostics .ps-row { justify-content:flex-end }
      }
      .dq-switch .ps-compare { display:inline-flex; align-items:center; gap:6px; cursor:pointer; font-size:12px; white-space:nowrap }
      .dq-switch .ps-compare input { appearance:auto; width:14px; height:14px; min-height:0; flex:none; margin:0; padding:0; cursor:pointer; accent-color:#245fca }
      .dq-switch .ps-report { display:block; margin-top:8px; height:1.6em; line-height:1.6; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
      .dq-switch .ps-ok { color:var(--dsw-alias-state-success-primary,#097548); font-weight:600 }
      .dq-switch .ps-fail { color:var(--dsw-alias-state-error-primary,#c32f31); font-weight:600 }
    `

    function apply(ctx) {
      const form = ctx.configForms.get(id)
      for (const [name, label, Component] of [
        ['settings.section', '网络代理', Panel],
        ['conversation.session.header.utilities', '网络代理', Header],
      ]) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, label, id, order: 20 }, () => h(Component, { form })))
      }
    }
    return { name: id, inject: ['slots', 'configForms'], apply }
  },
});
