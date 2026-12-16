import { AsyncLocalStorage } from 'node:async_hooks'
import { environment, plan } from './policy.js'

// 每次迭代都在对应模型的异步上下文内运行，调用方消费数据时回到原上下文。
async function* scopedStream(scope, getRoute, start) {
  const route = getRoute()
  if (!route) return yield* start()
  route.users++
  const run = fn => scope.run(route.dispatcher, fn)
  try {
    const iterator = run(() => start()[Symbol.asyncIterator]())
    let done = false
    try {
      while (!done) {
        const item = await run(() => iterator.next())
        done = item.done
        if (!done) yield item.value
      }
    } finally {
      if (!done) await run(() => iterator.return?.())
    }
  } finally {
    if (--route.users === 0 && route.retired) drain(route.dispatcher)
  }
}

function drain(dispatcher) {
  void dispatcher.close().catch(() => {})
}

// 宿主的 disposer 先同步恢复全局策略，再等待在途请求排空。
export function createRouter({ install, createDispatcher, getGlobal, setGlobal, readSystem }) {
  const scope = new AsyncLocalStorage()
  let current = { state: 'off' }
  let routes = new Map()
  let detach
  let tail = Promise.resolve()
  let stopped = false

  function release() {
    detach?.()
    detach = undefined
    for (const route of routes.values()) {
      route.retired = true
      if (!route.users) drain(route.dispatcher)
    }
    routes.clear()
  }

  async function change(next) {
    if (next.state !== 'active') {
      release()
      return
    }
    const prepared = new Map()
    try {
      for (const [id, url] of next.routes) {
        const dispatcher = await createDispatcher(environment(url, url, next.bypass))
        prepared.set(id, { dispatcher, users: 0, retired: false })
      }
    } catch (error) {
      for (const entry of prepared.values()) drain(entry.dispatcher)
      throw error
    }
    release()
    routes = prepared
    const restore = await install(environment(next.http, next.https, next.bypass), () => {
      throw new Error('代理地址未通过宿主校验。')
    })
    detach = () => { void restore().catch(() => {}) }
    if (routes.size) {
      const base = getGlobal()
      const wrapped = base.compose(dispatch => (options, handler) => {
        const selected = scope.getStore()
        return selected ? selected.dispatch(options, handler) : dispatch(options, handler)
      })
      setGlobal(wrapped)
    }
  }

  async function sync(config) {
    if (stopped) return
    let next
    try {
      const system = config.enabled && config.mode === 'system' ? await readSystem() : null
      next = plan(config, system)
    } catch (error) {
      next = { state: 'error', message: error.message }
    }
    if (stopped || JSON.stringify(next) === JSON.stringify(current)) return
    try {
      await change(next)
      current = next
    } catch {
      release()
      current = { state: 'error', message: '无法装载代理，已恢复宿主原有策略。' }
    }
  }

  return {
    refresh(config) {
      tail = tail.then(() => sync(config))
      return tail
    },
    async status() {
      await tail
      return current
    },
    stream(provider, start) {
      return routes.has(provider) ? scopedStream(scope, () => routes.get(provider), start) : start()
    },
    async close() {
      stopped = true
      await tail
      release()
    },
  }
}
