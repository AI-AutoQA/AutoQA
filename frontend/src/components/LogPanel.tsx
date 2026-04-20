import { useEffect, useRef, useState } from 'react'
import { createStompClient } from '@/lib/stomp'
import type { LogEntry } from '@/types'

interface Props {
  jobId: number
  /** PENDING 또는 RUNNING 상태일 때 true — STOMP 연결을 유지한다 */
  active: boolean
}

export default function LogPanel({ jobId, active }: Props) {
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [connected, setConnected] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!active) return

    const client = createStompClient()

    client.onConnect = () => {
      setConnected(true)
      client.subscribe(`/topic/jobs/${jobId}/logs`, (frame) => {
        try {
          const entry: LogEntry = JSON.parse(frame.body)
          setLogs((prev) => [...prev, entry])
        } catch {
          setLogs((prev) => [
            ...prev,
            { timestamp: new Date().toISOString(), message: frame.body },
          ])
        }
      })
    }

    client.onDisconnect = () => setConnected(false)
    client.onStompError  = () => setConnected(false)

    client.activate()

    return () => {
      client.deactivate()
      setConnected(false)
    }
  }, [jobId, active])

  // 새 로그가 추가될 때 자동 스크롤
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [logs])

  return (
    <div className="bg-gray-950 rounded-xl overflow-hidden border border-gray-800">
      {/* 헤더 */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-800">
        <span className="text-sm font-medium text-gray-300">실시간 로그</span>
        <span
          className={`text-xs px-2 py-0.5 rounded-full font-medium ${
            connected
              ? 'bg-green-900/60 text-green-400'
              : active
              ? 'bg-yellow-900/40 text-yellow-500'
              : 'bg-gray-800 text-gray-500'
          }`}
        >
          {connected ? '● 연결됨' : active ? '연결 중...' : '대기'}
        </span>
      </div>

      {/* 로그 출력 영역 */}
      <div className="h-72 overflow-y-auto p-4 font-mono text-xs space-y-0.5">
        {logs.length === 0 ? (
          <p className="text-gray-600">{active ? '로그를 기다리는 중...' : '표시할 로그가 없습니다.'}</p>
        ) : (
          logs.map((log, i) => (
            <div key={i} className="flex gap-3 text-gray-300 leading-relaxed">
              <span className="shrink-0 text-gray-600 select-none">
                {new Date(log.timestamp).toLocaleTimeString('ko-KR')}
              </span>
              <span>{log.message}</span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
