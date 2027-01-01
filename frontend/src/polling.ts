// The refresh callback handles request errors. Wait for it before scheduling the next poll.
export function pollAfterCompletion(refresh: () => Promise<void>, interval: number) {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  async function poll() {
    await refresh()
    if (!closed) timer = setTimeout(poll, interval)
  }
  void poll()
  return () => {
    closed = true
    clearTimeout(timer)
  }
}
