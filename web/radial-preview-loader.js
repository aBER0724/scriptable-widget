function createLoaderState() {
  return { cache: new Map(), pending: new Map(), queue: [], active: 0 }
}

function settle(job, method, value) {
  if (job.settled) return
  job.settled = true
  job[method](value)
}

export function createRadialPreviewLoader({ load, maxConcurrent = 2 }) {
  if (typeof load !== "function") throw new TypeError("load must be a function")
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError("maxConcurrent must be a positive integer")
  }
  let current = createLoaderState()

  function pump(state) {
    while (state.active < maxConcurrent && state.queue.length > 0) {
      const job = state.queue.shift()
      if (job.settled) continue
      state.active += 1
      void run(state, job)
    }
  }

  async function run(state, job) {
    let value = null
    let error = null
    try {
      value = await load(job.input)
    } catch (caught) {
      error = caught
    }
    state.active -= 1
    if (state !== current || job.settled) {
      settle(job, "resolve", null)
      return
    }
    state.pending.delete(job.key)
    if (error) {
      settle(job, "reject", error)
      pump(state)
      return
    }
    state.cache.set(job.key, value)
    settle(job, "resolve", value)
    pump(state)
  }

  return {
    load(key, input) {
      const state = current
      if (state.cache.has(key)) return Promise.resolve(state.cache.get(key))
      const existing = state.pending.get(key)
      if (existing) return existing.promise
      let resolveJob
      let rejectJob
      const promise = new Promise((resolve, reject) => {
        resolveJob = resolve
        rejectJob = reject
      })
      const job = { key, input, promise, settled: false, resolve: resolveJob, reject: rejectJob }
      state.pending.set(key, job)
      state.queue.push(job)
      pump(state)
      return promise
    },
    clear() {
      const previous = current
      current = createLoaderState()
      for (const job of [...previous.queue, ...previous.pending.values()]) {
        settle(job, "resolve", null)
      }
      previous.queue = []
      previous.pending.clear()
      previous.cache.clear()
    }
  }
}
