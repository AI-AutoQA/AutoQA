// QA WebSocket 연결을 페이지 컴포넌트보다 상위에서 관리하는 싱글턴.
// - localStorage(REPORT_ID_KEY)의 reportId로 모듈 임포트 시 자동 부트스트랩
// - ensureConnection(id)는 같은 id면 no-op, 다른 id면 재연결
// - 컴포넌트는 onEvent / onLog로 listener 등록, 언마운트 시 unsubscribe만 호출 (연결은 유지)
// - 가장 최근 detail/완료 이벤트의 스냅샷을 보관해 늦게 마운트된 페이지가 즉시 rehydrate 가능

import type { Client } from '@stomp/stompjs'
import {
  connectQaSocket,
  REPORT_ID_KEY,
  type PipelineDetailStageData,
  type QaLogEntry,
  type QaWsEvent,
} from './qaWs'

export type QaWsChannel = 'page-discover' | 'scenario-generate' | 'execute'

export type QaEventListener = (event: QaWsEvent, channel: QaWsChannel) => void
export type QaLogListener = (entry: QaLogEntry) => void

export interface QaPipelineSnapshot {
  detailMessage: string | null
  detailStage: string | null
  detailOrder: number | null
  detailUpdatedAt: string | null
  pageAnalysisDone: boolean
  scenarioReady: boolean
  executeDone: boolean
  failed: boolean
  failureMessage: string | null
}

const FINAL_EVENT_TYPES = new Set<string>([
  'PAGE_ANALYSIS_DONE',
  'SCENARIO_GENERATE_DONE',
  'QA_EXECUTE_DONE',
  'PAGE_ANALYSIS_FAILED',
  'SCENARIO_GENERATE_FAILED',
  'QA_EXECUTE_FAILED',
])

function emptySnapshot(): QaPipelineSnapshot {
  return {
    detailMessage: null,
    detailStage: null,
    detailOrder: null,
    detailUpdatedAt: null,
    pageAnalysisDone: false,
    scenarioReady: false,
    executeDone: false,
    failed: false,
    failureMessage: null,
  }
}

class QaSocketManager {
  private client: Client | null = null
  private reportId: string | null = null
  private snapshot: QaPipelineSnapshot = emptySnapshot()
  private eventListeners = new Set<QaEventListener>()
  private logListeners = new Set<QaLogListener>()

  ensureConnection(reportId: string) {
    if (!reportId) return
    if (this.reportId === reportId && this.client) return
    this.disconnect()
    this.reportId = reportId
    this.snapshot = emptySnapshot()
    this.client = connectQaSocket(reportId, {
      onPageDiscover: (e) => this.handle(e, 'page-discover'),
      onScenarioGenerate: (e) => this.handle(e, 'scenario-generate'),
      onExecute: (e) => this.handle(e, 'execute'),
      onLog: (entry) => this.logListeners.forEach((l) => l(entry)),
    })
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(REPORT_ID_KEY, reportId)
      } catch {
        // ignore quota / private mode errors
      }
    }
  }

  disconnect() {
    if (this.client) {
      try {
        void this.client.deactivate()
      } catch {
        // ignore deactivate errors during teardown
      }
      this.client = null
    }
    this.reportId = null
    this.snapshot = emptySnapshot()
  }

  /** 사용자가 명시적으로 파이프라인 종료 (localStorage도 함께 정리) */
  endPipeline() {
    this.disconnect()
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(REPORT_ID_KEY)
      } catch {
        // ignore
      }
    }
  }

  getReportId(): string | null {
    return this.reportId
  }

  getSnapshot(): QaPipelineSnapshot {
    return this.snapshot
  }

  onEvent(listener: QaEventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  onLog(listener: QaLogListener): () => void {
    this.logListeners.add(listener)
    return () => {
      this.logListeners.delete(listener)
    }
  }

  private handle(event: QaWsEvent, channel: QaWsChannel) {
    this.updateSnapshot(event)
    this.eventListeners.forEach((l) => l(event, channel))

    // 전체 파이프라인 완료/실패 신호일 때 자동 정리는 하지 않는다.
    // (사용자가 결과 화면에서 추가로 데이터를 더 받을 수 있으므로 명시적으로 endPipeline() 호출이 필요)
    void FINAL_EVENT_TYPES
  }

  private updateSnapshot(event: QaWsEvent) {
    const data = (event.data ?? null) as PipelineDetailStageData | null
    const message = data?.detailMessage ?? event.message
    const stage = data?.detailStage ?? event.eventType
    const order = data?.detailOrder
    const updatedAt = data?.detailUpdatedAt ?? event.timestamp

    if (message) this.snapshot.detailMessage = message
    if (stage) this.snapshot.detailStage = stage
    if (typeof order === 'number') this.snapshot.detailOrder = order
    if (updatedAt) this.snapshot.detailUpdatedAt = updatedAt

    switch (event.eventType) {
      case 'PAGE_ANALYSIS_DONE':
        this.snapshot.pageAnalysisDone = true
        break
      case 'SCENARIO_GENERATE_DONE':
        this.snapshot.scenarioReady = true
        break
      case 'QA_EXECUTE_DONE':
        this.snapshot.executeDone = true
        break
      case 'PAGE_ANALYSIS_FAILED':
      case 'SCENARIO_GENERATE_FAILED':
      case 'QA_EXECUTE_FAILED':
      case 'FAILED':
        this.snapshot.failed = true
        if (message) this.snapshot.failureMessage = message
        break
    }
  }
}

export const qaSocketManager = new QaSocketManager()

// 모듈 임포트 시 localStorage에 reportId가 있으면 자동 재연결.
// (페이지 새로고침 후에도 진행 중이던 파이프라인 상태를 끊김 없이 이어받기 위함)
if (typeof window !== 'undefined') {
  try {
    const saved = window.localStorage.getItem(REPORT_ID_KEY)
    if (saved) qaSocketManager.ensureConnection(saved)
  } catch {
    // ignore
  }
}
