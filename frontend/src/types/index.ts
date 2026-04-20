export interface Project {
  id: number
  name: string
  baseUrl: string
  description: string | null
  createdAt: string
  updatedAt: string
}

export interface ProjectCreateRequest {
  name: string
  baseUrl: string
  description?: string
}

export type TestJobStatus = 'PENDING' | 'RUNNING' | 'PASSED' | 'FAILED' | 'ERROR'

export interface TestJob {
  id: number
  projectId: number
  projectName: string
  status: TestJobStatus
  testType: string
  scenarioPrompt: string | null
  reportPath: string | null
  createdAt: string
  updatedAt: string
}

export interface TestJobCreateRequest {
  projectId: number
  testType?: string
  scenarioPrompt?: string
}

export interface TestResult {
  id: number
  testJobId: number
  totalTests: number
  passedTests: number
  failedTests: number
  durationMs: number
  reportUrl: string | null
  createdAt: string
}

export interface ApiResponse<T> {
  success: boolean
  message: string
  data: T
}

export interface LogEntry {
  timestamp: string
  message: string
}

export type Phase = 'idle' | 'pending' | 'running' | 'passed' | 'failed' | 'error'
