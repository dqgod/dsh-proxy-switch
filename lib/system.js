import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { proxyUrl, systemBypass, windowsPolicy } from './policy.js'

const execute = promisify(execFile)
const options = { windowsHide: true, timeout: 4000 }
const unavailable = '无法读取系统代理，请稍后重试或改用自定义地址。'

async function readWindows() {
  const reg = join(process.env.SystemRoot, 'System32', 'reg.exe')
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  const { stdout } = await execute(reg, ['query', key], options)
  return windowsPolicy(stdout)
}

function manualProxy(host, port) {
  if (!host || !Number(port)) return undefined
  const address = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
  return proxyUrl('http://' + address + ':' + port)
}

async function gsettings(group, key) {
  const { stdout } = await execute('/usr/bin/gsettings', ['get', 'org.gnome.system.proxy' + group, key], options)
  return stdout.trim().replace(/^'(.*)'$/, '$1')
}

export async function desktopPolicy(get = gsettings) {
  const mode = await get('', 'mode')
  if (mode === 'auto') throw new Error('暂不支持自动代理脚本，请使用自定义地址。')
  if (mode !== 'manual') return null
  const [host, port, tlsHost, tlsPort, ignored, auth] = await Promise.all([
    get('.http', 'host'), get('.http', 'port'), get('.https', 'host'), get('.https', 'port'),
    get('', 'ignore-hosts'), get('.http', 'use-authentication'),
  ])
  if (auth === 'true') throw new Error('系统代理需要认证，请使用无需认证的代理地址。')
  const http = manualProxy(host, port)
  const https = manualProxy(tlsHost, tlsPort) || http
  if (!https) return null
  const entries = Array.from(ignored.matchAll(/'([^']*)'/g), match => match[1])
  return { http, https, ...systemBypass(entries) }
}

// 宿主安装代理会改写 process.env。只在插件挂载时读取原值，避免将自定义代理误认成系统代理。
export function createSystemReader({ platform = process.platform, env = process.env, desktop = desktopPolicy } = {}) {
  const value = key => env[key]?.trim() || env[key.toUpperCase()]?.trim()
  const all = value('all_proxy')
  const http = value('http_proxy') || all
  const https = value('https_proxy') || all || http
  const bypass = value('no_proxy') || ''
  return async () => {
    try {
      if (platform === 'win32') return await readWindows()
      if (https) return {
        http: http && proxyUrl(http),
        https: proxyUrl(https),
        ...systemBypass(bypass.split(/[,\s]+/)),
      }
      if (platform === 'linux') return await desktop()
      return null
    } catch (error) {
      if (error.code === 'ENOENT' && platform === 'linux') return null
      if (error.code !== undefined || error.cmd) throw new Error(unavailable)
      throw error
    }
  }
}
