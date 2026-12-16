import { createRequire } from 'node:module'
import z from '@deepseek-ai/schemastery'
import {
  createRouteDispatcher, installProxyFromEnvironment, proxyRouteFor,
} from '@deepseek-ai/dsh-http-proxy'
import { createSystemReader } from './system.js'
import { createRouter } from './routes.js'
import { probeHandler } from './probe.js'

export const name = '@dqgod/dsh-proxy-switch'
export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  mode: z.union(['system', 'custom']).default('system').volatile(),
  customUrl: z.string().default('').volatile(),
  noProxy: z.string().default('').volatile(),
  providers: z.array(z.object({
    provider: z.string().required(),
    mode: z.union(['direct', 'custom']).required(),
    url: z.string().default(''),
  })).default([]).volatile(),
})

// 从宿主的代理模块加载同一个 undici，保持 Dispatcher 与 Node fetch 兼容。
function hostDispatcher() {
  return createRequire(import.meta.resolve('@deepseek-ai/dsh-http-proxy'))('undici')
}

export function apply(ctx, config) {
  const readSystem = createSystemReader()
  const router = createRouter({
    install: installProxyFromEnvironment,
    createDispatcher: createRouteDispatcher,
    getGlobal: () => hostDispatcher().getGlobalDispatcher(),
    setGlobal: value => hostDispatcher().setGlobalDispatcher(value),
    readSystem,
  })
  const refresh = () => router.refresh(Object.fromEntries(
    Object.entries(config).map(([key, ref]) => [key, ref.get()]),
  ))
  ctx.effect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (config.enabled.get() && config.mode.get() === 'system') void refresh()
    }, 30000)
    timer.unref()
    return () => {
      clearInterval(timer)
      return router.close()
    }
  }, 'proxy-switch: runtime')
  ctx.on('loader/volatile-update', refresh)
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  let providers = () => []
  ctx.inject(['llm'], child => {
    child.effect(() => {
      providers = () => child.llm.listProviders().map(item => item.id)
      return () => { providers = () => [] }
    })
    child.on('llm/stream', (options, next) => router.stream(options.provider, next), { global: true })
  })
  ctx.inject(['connection'], child => {
    child.connection.fetch.register({
      path: '/api/dsh-proxy-switch/probe',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: probeHandler({
        transport: hostDispatcher, routeFor: proxyRouteFor, runtime: router.status, readSystem,
      }),
    })
    child.connection.fetch.register({
      path: '/api/dsh-proxy-switch/status',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const target = new URL(request.url).searchParams.get('origin')
        const url = target && URL.parse(target)
        if (target && (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== target))
          return new Response(null, { status: 400 })
        const { routes, bypass, ...status } = await router.status()
        return Response.json({
          ...status, providers: providers(),
          proxied: url ? proxyRouteFor(url).proxied : undefined,
        }, { headers: { 'cache-control': 'no-store' } })
      },
    })
  })
}
