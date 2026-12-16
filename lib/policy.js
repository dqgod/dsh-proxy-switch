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

export function plan(config) {
  if (!config.enabled) return { state: 'off' }
  if (!config.customUrl?.trim()) throw new Error('请先填写代理地址。')
  const url = proxyUrl(config.customUrl)
  const bypass = bypassList(config.noProxy)
  const routes = new Map()
  for (const row of config.providers) {
    const id = row.provider.trim()
    if (!id || routes.has(id)) throw new Error('提供商 ID 需要填写，且不能重复。')
    if (!['direct', 'custom'].includes(row.mode)) throw new Error('未知分流模式。')
    routes.set(id, row.mode === 'direct' ? null : proxyUrl(row.url))
  }
  return { state: 'active', url, bypass, routes: [...routes] }
}

export function environment(url, bypass) {
  const values = { HTTP_PROXY: url, HTTPS_PROXY: url, NO_PROXY: bypass }
  return { get: name => values[name] ? { value: values[name] } : undefined }
}
