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

export interface QaWsEvent<T = unknown> {
  eventType:
    | PageDiscoverEventType
    | ScenarioGenerateEventType
    | ExecuteEventType
    | string
  reportId: string
  timestamp: string
  message: string
  data: T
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

export interface QaWsHandlers {
  onPageDiscover?: (event: QaWsEvent) => void
  onScenarioGenerate?: (event: QaWsEvent) => void
  onExecute?: (event: QaWsEvent) => void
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
      if (handlers.onPageDiscover) {
        const destination = `/topic/qa/report/${reportId}/page-discover`
        client.subscribe(
          destination,
          (msg: IMessage) => {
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
      handlers.onConnect?.()
    },
    onStompError: (frame) => {
      handlers.onError?.(frame)
    },
    onWebSocketError: (e) => {
      handlers.onError?.(e)
    },
  })

  client.activate()
  return client
}
