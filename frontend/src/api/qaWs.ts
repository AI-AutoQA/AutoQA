import { Client, type IMessage } from '@stomp/stompjs'
import SockJS from 'sockjs-client'
import { useAuthStore } from '@/store/authStore'

export const REPORT_ID_KEY = 'autoqa.activeReportId'

export type PageDiscoverEventType =
  | 'PAGE_ANALYSIS_STARTED'
  | 'PAGE_ANALYSIS_DONE'
  | 'PAGE_ANALYSIS_FAILED'

export type ScenarioGenerateEventType =
  | 'SCENARIO_GENERATE_STARTED'
  | 'SCENARIO_GENERATE_DONE'
  | 'SCENARIO_GENERATE_FAILED'

export type ExecuteEventType =
  | 'EXECUTE_STARTED'
  | 'QA_EXECUTE_DONE'
  | 'QA_EXECUTE_FAILED'

export type ScenarioDescriptionEventType =
  | 'SCENARIO_DESCRIPTION_READY'
  | 'SCENARIO_DESCRIPTION_FAILED'

export type PipelineDetailEventType =
  | 'PIPELINE_DETAIL_STAGE_CHANGED'
  // New backend emits the detailStage name directly as the eventType.
  | 'PAGE_ANALYSIS_REQUESTED'
  | 'ANALYSIS_SERVER_STARTING'
  | 'SITE_ANALYZING'
  | 'ANALYSIS_RESULT_CHECKING'
  | 'AI_SERVER_REQUESTED'
  | 'AI_SERVER_STARTING'
  | 'AI_SERVER_LOADING'
  | 'SCENARIO_GENERATING'
  | 'VALIDATING_AND_PREPARING'
  | 'EXECUTE_REQUESTED'
  | 'EXECUTE_SERVER_STARTING'
  | 'EXECUTING'
  | 'FAILED'

export type PipelineDetailSource =
  | 'backend'
  | 'backend-execute'
  | 'ai'
  | 'playwright'

export type PipelineDetailStage =
  | 'PAGE_ANALYSIS_REQUESTED'
  | 'ANALYSIS_SERVER_STARTING'
  | 'SITE_ANALYZING'
  | 'ANALYSIS_RESULT_CHECKING'
  | 'AI_SERVER_REQUESTED'
  | 'AI_SERVER_STARTING'
  | 'AI_SERVER_LOADING'
  | 'SCENARIO_GENERATING'
  | 'VALIDATING_AND_PREPARING'
  | 'EXECUTE_REQUESTED'
  | 'EXECUTE_SERVER_STARTING'
  | 'EXECUTING'
  | 'FAILED'

export interface PipelineDetailStageData {
  status: string
  detailStage: PipelineDetailStage | string
  detailMessage: string
  detailSource: PipelineDetailSource
  detailOrder: number
  detailUpdatedAt: string
}

export interface QaWsEvent<T = unknown> {
  eventType:
    | PageDiscoverEventType
    | ScenarioGenerateEventType
    | ExecuteEventType
    | PipelineDetailEventType
    | string
  reportId: string
  timestamp: string
  message: string
  data: T
}

export interface QaLogEntry {
  ts: string
  source: PipelineDetailSource
  stage: string
  eventType: string
  message: string
  raw: string
}

export interface PageAnalysisDoneData {
  briefS3Url: string
  summaryS3Url: string
}

export interface PageAnalysisFailedData {
  errorMessage: string
}

export interface ScenarioGenerateDoneData {
  scenarioCount?: number
  scenariosS3Url?: string
}

export interface ScenarioGenerateFailedData {
  errorMessage: string
}

export interface QaExecuteDoneData {
  resultS3Url: string
  totalScenarios: number
  passed: number
  partial: number
  failed: number
}

export interface QaExecuteFailedData {
  errorMessage: string
}

// scenarios-description 채널의 페이로드는 data 래퍼 없이 top-level 필드로 온다.
export interface ScenarioDescriptionEvent {
  eventType: ScenarioDescriptionEventType | string
  reportId: string
  total?: number
  failed?: number
  elapsedMs?: number
  reason?: string
}

// ============ Playwright realtime events (eventVersion 2.4) ============
//
// Channel: /topic/jobs/{reportId}/logs
// Carries both legacy log/status entries and the new structured
// kind: "realtime-event" envelopes. Frontend dispatches based on `kind`.

export type PlaywrightStage = 'analysis' | 'execute' | string
export type PlaywrightStatus =
  | 'RUNNING'
  | 'PASSED'
  | 'PARTIAL'
  | 'FAILED'
  | 'ERROR'
  | 'SKIPPED'
  | 'BLOCKED'
  | string

export interface PlaywrightProgress {
  scope: string
  unit: string
  current: number
  total: number
  percent: number
}

export interface AnalysisPageRealtimeData {
  pageIndex: number
  url: string
  path?: string
  title?: string
  status: 'analyzed_successfully' | 'manual_verification_required' | string
  failureReason?: string
  discoveredFrom?: {
    pageIndex: number
    url: string
    path?: string
  }
}

export interface ExecutionStepData {
  stepIndex: number
  stepId: string
  name: string
  status: string
  durationMs?: number
  retryCount?: number
  maxRetries?: number
  failure?: {
    reason: string
    errorCode?: string
    screenshotAvailable?: boolean
  }
}

export interface ExecutionScenarioData {
  scenarioId: string
  scenarioName?: string
  scenarioIndex: number
  status?: string
  durationMs?: number
}

export interface PlaywrightRealtimeEvent {
  eventVersion?: string
  producer?: string
  kind: 'realtime-event' | string
  eventType: string
  timestamp?: string
  sequence?: number
  jobId?: string
  projectId?: number
  jobType?: string
  testType?: string
  stage?: PlaywrightStage
  status?: PlaywrightStatus
  message?: string
  log?: string
  progress?: PlaywrightProgress
  target?: { url?: string }
  analysis?: {
    page?: AnalysisPageRealtimeData
    summary?: Record<string, unknown>
    graph?: { nodeCount?: number; edgeCount?: number }
    failures?: unknown[]
  }
  scenario?: ExecutionScenarioData
  step?: ExecutionStepData
  execution?: Record<string, unknown>
  artifacts?: Record<string, unknown>
}

export interface QaWsHandlers {
  onPageDiscover?: (event: QaWsEvent) => void
  onScenarioGenerate?: (event: QaWsEvent) => void
  onExecute?: (event: QaWsEvent) => void
  onScenarioDescription?: (event: ScenarioDescriptionEvent) => void
  onLog?: (entry: QaLogEntry) => void
  onPlaywrightEvent?: (event: PlaywrightRealtimeEvent) => void
  onConnect?: () => void
  onSubscribe?: (destination: string) => void
  onError?: (error: unknown) => void
}

function buildAuthHeaders(): Record<string, string> {
  const token = useAuthStore.getState().accessToken
  return token ? { Authorization: `Bearer ${token}` } : {}
}

function buildSubscribeHeaders(id: string): Record<string, string> {
  return {
    id,
    ...buildAuthHeaders(),
  }
}

function logIncoming(topic: string, reportId: string, msg: IMessage) {
  const tag = `[QA-WS:${topic}]`
  // eslint-disable-next-line no-console
  console.groupCollapsed(`${tag} report=${reportId}`)
  // eslint-disable-next-line no-console
  console.log('headers', msg.headers)
  // eslint-disable-next-line no-console
  console.log('raw body', msg.body)
  try {
    const parsed = JSON.parse(msg.body)
    // eslint-disable-next-line no-console
    console.log('parsed', parsed)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('JSON parse failed', e)
  }
  // eslint-disable-next-line no-console
  console.groupEnd()
}

export function connectQaSocket(reportId: string, handlers: QaWsHandlers): Client {
  const client = new Client({
    webSocketFactory: () => new SockJS('/ws') as unknown as WebSocket,
    reconnectDelay: 4000,
    heartbeatIncoming: 10000,
    heartbeatOutgoing: 10000,
    connectHeaders: buildAuthHeaders(),
    beforeConnect: () => {
      client.connectHeaders = buildAuthHeaders()
    },
    onConnect: () => {
      // eslint-disable-next-line no-console
      console.log(`[QA-WS] connected · report=${reportId}`)
      if (handlers.onPageDiscover) {
        const destination = `/topic/qa/report/${reportId}/page-discover`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('page-discover', reportId, msg)
            try {
              const event = JSON.parse(msg.body) as QaWsEvent
              handlers.onPageDiscover?.(event)
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-page-discover-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      if (handlers.onScenarioGenerate) {
        const destination = `/topic/qa/report/${reportId}/scenario-generate`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('scenario-generate', reportId, msg)
            try {
              const event = JSON.parse(msg.body) as QaWsEvent
              handlers.onScenarioGenerate?.(event)
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-scenario-generate-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      if (handlers.onExecute) {
        const destination = `/topic/qa/report/${reportId}/execute`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('execute', reportId, msg)
            try {
              const event = JSON.parse(msg.body) as QaWsEvent
              handlers.onExecute?.(event)
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-execute-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      if (handlers.onScenarioDescription) {
        const destination = `/topic/qa/report/${reportId}/scenarios-description`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('scenarios-description', reportId, msg)
            try {
              const event = JSON.parse(msg.body) as ScenarioDescriptionEvent
              handlers.onScenarioDescription?.(event)
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-scenarios-description-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      if (handlers.onLog) {
        const destination = `/topic/qa/report/${reportId}/logs`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('logs', reportId, msg)
            try {
              const entry = JSON.parse(msg.body) as QaLogEntry
              handlers.onLog?.(entry)
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-logs-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      if (handlers.onPlaywrightEvent) {
        const destination = `/topic/jobs/${reportId}/logs`
        client.subscribe(
          destination,
          (msg: IMessage) => {
            logIncoming('jobs-logs', reportId, msg)
            try {
              const parsed = JSON.parse(msg.body) as PlaywrightRealtimeEvent
              if (parsed && parsed.kind === 'realtime-event') {
                handlers.onPlaywrightEvent?.(parsed)
              }
            } catch (e) {
              handlers.onError?.(e)
            }
          },
          buildSubscribeHeaders(`qa-jobs-logs-${reportId}`),
        )
        handlers.onSubscribe?.(destination)
      }
      handlers.onConnect?.()
    },
    onStompError: (frame) => {
      // eslint-disable-next-line no-console
      console.error('[QA-WS] STOMP error', frame.headers, frame.body)
      handlers.onError?.(frame)
    },
    onWebSocketError: (e) => {
      // eslint-disable-next-line no-console
      console.error('[QA-WS] WebSocket error', e)
      handlers.onError?.(e)
    },
    onWebSocketClose: (e) => {
      // eslint-disable-next-line no-console
      console.warn('[QA-WS] WebSocket closed', { code: e?.code, reason: e?.reason })
    },
  })

  client.activate()
  return client
}
