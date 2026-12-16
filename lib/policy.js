import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'

const execute = promisify(execFile)

export function proxyUrl(input) {
  const raw = input.trim()
  const url = URL.parse(raw.includes('://') ? raw : 'http://' + raw)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.port === '0' ||
      /[\s@?#\\]/.test(raw) || url.username || url.password || url.pathname !== '/') {
    throw new Error('请填写 HTTP(S) 代理地址，不含账号、密码、路径或参数。')
  }
  return url.origin
}

export function bypassList(text) {
  const entries = new Set(text.toLowerCase().split(/[,;\s，]+/).filter(Boolean))
  const result = new Set()
  let ranges = 0
  for (const item of entries) {
    // 0.3 的原生匹配器只识别具体地址。保留配置中的简写，仅展开传给宿主的名单。
    if (/^(?:\d{1,3}\.){3}\*$/.test(item)) {
      const prefix = item.slice(0, -1)
      if (prefix.split('.').some(part => Number(part) > 255 || /^0\d/.test(part)))
        throw new Error('请检查 IPv4 网段中的数字。')
      if (++ranges > 4) throw new Error('直连名单最多支持 4 个末段通配网段。')
      for (let i = 0; i < 256; i++) result.add(prefix + i)
      continue
    }
    if (item !== '*' && !/^(?:(?:\*?\.)?[\w.-]+|\[[a-f0-9:]+\]|::1)(?::\d{1,5})?$/.test(item))
      throw new Error('直连名单支持域名、IP 或 192.168.0.* 这样的末段通配网段。')
    result.add(item)
  }
  return [...result].join(',')
}

// WinINET 允许为两种协议分别指定服务器。宿主会自动让 HTTPS 继承 HTTP。
export function windowsPolicy(text) {
  const fields = new Map()
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(ProxyEnable|ProxyServer|ProxyOverride)\s+REG_\w+\s+(.+)$/i)
    if (match) fields.set(match[1].toLowerCase(), match[2].trim())
  }
  if (Number(fields.get('proxyenable')) !== 1) return null
  const value = fields.get('proxyserver') || ''
  const servers = new Map()
  for (const part of value.split(';')) {
    const match = part.match(/^\s*(https?)\s*=\s*(.+)$/i)
    if (match) servers.set(match[1].toLowerCase(), proxyUrl(match[2]))
  }
  if (!value.includes('=') && value) servers.set('http', proxyUrl(value))
  if (!servers.size) throw new Error('系统中没有可用的 HTTP(S) 代理。')
  const bypass = []
  let skipped = 0
  for (const item of (fields.get('proxyoverride') || '').split(';').filter(Boolean)) {
    try { bypass.push(bypassList(item)) } catch { skipped++ }
  }
  return {
    http: servers.get('http'), https: servers.get('https') || servers.get('http'),
    bypass: bypass.join(','), skipped,
  }
}

export async function readSystem() {
  if (process.platform !== 'win32') throw new Error('系统代理仅支持 Windows，请选择自定义地址。')
  let stdout
  try {
    const reg = join(process.env.SystemRoot, 'System32', 'reg.exe')
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    const result = await execute(reg, ['query', key], { windowsHide: true, timeout: 4000 })
    stdout = result.stdout
  } catch {
    throw new Error('无法读取 Windows 系统代理，请稍后重试或改用自定义地址。')
  }
  return windowsPolicy(stdout)
}

export function plan(config, system) {
  if (!config.enabled) return { state: 'off' }
  if (!['system', 'custom'].includes(config.mode)) throw new Error('未知代理模式。')
  if (config.mode === 'system' && !system) return { state: 'waiting' }
  const custom = config.mode === 'custom' ? proxyUrl(config.customUrl) : undefined
  const source = custom ? { http: custom, https: custom } : system
  const bypass = bypassList([config.noProxy, source.bypass].join(','))
  const routes = new Map()
  for (const row of config.providers) {
    const id = row.provider.trim()
    if (!id || routes.has(id)) throw new Error('提供商 ID 需要填写，且不能重复。')
    if (!['direct', 'custom'].includes(row.mode)) throw new Error('未知分流模式。')
    routes.set(id, row.mode === 'direct' ? null : proxyUrl(row.url))
  }
  return {
    state: 'active', http: source.http, https: source.https, bypass,
    skipped: source.skipped || 0, routes: [...routes],
  }
}

export function environment(http, https, bypass) {
  const values = { HTTP_PROXY: http, HTTPS_PROXY: https, NO_PROXY: bypass }
  return { get: name => values[name] ? { value: values[name] } : undefined }
}
