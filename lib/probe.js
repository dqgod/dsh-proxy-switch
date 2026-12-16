import { isIP } from 'node:net'
import { proxyUrl } from './policy.js'

function failure(error, signal) {
  if (signal.aborted) return signal.reason?.name === 'TimeoutError' ? '连接超时' : '检测已取消'
  const cause = error.cause?.cause ?? error.cause ?? error
  const refusal = cause.message?.match(/Proxy response \((\d{3})\)/i)
  if (refusal) return refusal[1] === '407' ? '代理需要认证（407）' : '代理拒绝连接（' + refusal[1] + '）'
  const code = cause.code || cause.errors?.[0]?.code
  if (/CERT|TLS|SSL/.test(code)) return 'TLS 握手或证书校验失败'
  return ({
    ECONNREFUSED: '连接被拒绝，请检查地址和端口',
    ECONNRESET: '连接被重置',
    ENOTFOUND: '域名解析失败',
    EAI_AGAIN: '域名解析超时',
    ETIMEDOUT: '连接超时',
    UND_ERR_CONNECT_TIMEOUT: '连接超时',
    UND_ERR_SOCKET: '连接已断开',
    ENETUNREACH: '网络不可达',
  })[code] ?? '连接失败'
}

// 仅销毁为本次请求创建的调度器，运行中的全局调度器归宿主管理。
async function measure(transport, url, signal, proxy, active) {
  const start = performance.now()
  let owned
  const elapsed = () => Math.round(performance.now() - start)
  try {
    if (!active) owned = proxy ? new transport.ProxyAgent(proxy) : new transport.Agent()
    const response = await transport.fetch(url, {
      dispatcher: active ?? owned, method: 'HEAD', credentials: 'omit',
      redirect: 'manual', signal, cache: 'no-store',
    })
    return { status: response.status, ms: elapsed() }
  } catch (error) {
    return { error: failure(error, signal), ms: elapsed() }
  } finally {
    if (owned) void owned.destroy().catch(() => {})
  }
}

function reply(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

export function probeHandler({ transport, routeFor, runtime, readSystem }) {
  let busy = false
  return async request => {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      return reply({ error: '请求格式错误。' }, 415)
    if (busy) return reply({ error: '正在检测，请稍后重试。' }, 429)
    busy = true
    try {
      const body = await request.text()
      if (body.length > 4096) return reply({ error: '地址过长。' }, 413)
      let data
      try { data = JSON.parse(body) } catch { return reply({ error: '请求格式错误。' }, 400) }
      const url = typeof data?.origin === 'string' && URL.parse(data.origin)
      if (!url || url.origin !== data.origin || url.protocol !== 'https:' || url.port ||
          !url.hostname.includes('.') || isIP(url.hostname) || /(?:^|\.)(localhost|local)\.?$/i.test(url.hostname))
        return reply({ error: '请输入使用标准端口的 HTTPS 网站域名。' }, 400)

      let proxy
      try {
        if (data.mode === 'custom' && typeof data.customUrl === 'string') proxy = proxyUrl(data.customUrl)
        else if (data.mode === 'system') proxy = (await readSystem())?.https
        else return reply({ error: '请选择系统代理或填入代理地址。' }, 400)
      } catch (error) {
        return reply({ error: error.message }, 400)
      }
      if (!proxy) return reply({ error: 'Windows 系统代理未开启，请开启或选择自定义地址。' }, 400)

      const state = await runtime()
      const route = routeFor(url)
      const applied = state.state === 'active' && route.proxied && route.proxy === proxy
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
      const client = transport()
      const [via, direct] = await Promise.all([
        measure(client, url, signal, proxy, applied ? route.dispatcher : undefined),
        data.compare === true ? measure(client, url, signal) : undefined,
      ])
      if (state !== await runtime()) return reply({ error: '检测期间配置已变化，请重新检测。' }, 409)
      return reply({ proxy, via, direct, applied, proxied: route.proxied, state: state.state })
    } catch {
      return reply({ error: '无法完成检测，请检查宿主连接。' }, 500)
    } finally {
      busy = false
    }
  }
}
