import { useEffect, useState } from 'react'
export function useBuildLog(id: number | undefined, expired: string | null | undefined) {
  const [log, setLog] = useState('')
  const [reconnecting, setReconnecting] = useState(false)
  useEffect(() => {
    setLog('')
    setReconnecting(false)
    if (!id || expired) return
    const events = new EventSource('/api/builds/' + id + '/events')
    const decoder = new TextDecoder()
    events.onopen = () => setReconnecting(false)
    events.onerror = () => setReconnecting(true)
    events.addEventListener('chunk', (e) => {
      const text = decoder.decode(
        Uint8Array.from(atob(e.data), (c) => c.charCodeAt(0)),
        { stream: true },
      )
      setLog((prev) => prev + text)
    })
    events.addEventListener('end', () => {
      events.close()
      const tail = decoder.decode()
      if (tail) setLog((prev) => prev + tail)
    })
    return () => events.close()
  }, [id, expired])
  return { log, reconnecting }
}
