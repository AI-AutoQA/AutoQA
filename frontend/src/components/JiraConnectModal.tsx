import { useEffect, useRef, useState } from 'react'
import axios from 'axios'
import type { Client } from '@stomp/stompjs'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import {
  jiraApi,
  detectJiraCase,
  type JiraIssueBody,
  type JiraIssueResult,
  type JiraBulkBody,
  type JiraBulkJobStatus,
  type JiraBulkScenarioResult,
  type JiraBulkTriggerResult,
  type JiraCase,
} from '@/api/jiraApi'
import {
  subscribeJiraBulkJob,
  type JiraBulkScenarioCompletedEvent,
  type JiraBulkSummaryEvent,
} from '@/api/qaWs'

// ─── Props ───────────────────────────────────────────────────
interface BaseProps {
  open: boolean
  onClose: () => void
  title?: string
}
type SingleProps = BaseProps & {
  mode: 'single'
  scenarioId: number
  onIssued?: (data: { scenarioId: number; result: JiraIssueResult }) => void
}
type BulkProps = BaseProps & {
  mode: 'bulk'
  reportId: string | number
  scenarioIds?: number[]
  onBulkScenarioDone?: (result: JiraBulkScenarioResult) => void
  onBulkDone?: (status: JiraBulkJobStatus) => void
}
type Props = SingleProps | BulkProps

// ─── State ───────────────────────────────────────────────────
type Phase =
  | 'probing'             // 첫 빈 POST 시도 중 (케이스 판별)
  | 'need-settings'       // email/api_token 폼 노출
  | 'saving-settings'     // PUT /jira-settings 진행 중
  | 'need-report-fields'  // base_url/project_key/issue_type 폼 노출
  | 'issuing'             // 발급 POST 진행 중 (single 또는 bulk 트리거)
  | 'bulk-polling'        // bulk job 폴링 중
  | 'done'                // 완료
  | 'fatal'               // 복구 불가 에러

interface SettingsForm {
  email: string
  api_token: string
}
interface ReportFieldsForm {
  base_url: string
  project_key: string
  issue_type: string
}

const POLL_INTERVAL_MS = 2000

// ─── Helpers ─────────────────────────────────────────────────
// 백엔드 message 추출.
// attachAuthInterceptors 가 axios 에러를 plain Error(message=백엔드 message) 로 변환해서
// reject 하므로, 주로 err 는 일반 Error 인스턴스. axios 케이스도 안전망으로 같이 처리.
function extractMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string } | undefined
    return data?.message ?? err.message ?? fallback
  }
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'string') return err
  return fallback
}

// 발급 트리거 — single이면 즉시 결과, bulk면 job_id 반환
type IssueOutcome =
  | { kind: 'single-success'; result: JiraIssueResult }
  | { kind: 'bulk-triggered'; trigger: JiraBulkTriggerResult }

async function triggerIssue(
  props: Props,
  body: JiraIssueBody | JiraBulkBody,
): Promise<IssueOutcome> {
  if (props.mode === 'single') {
    const result = await jiraApi.issueScenario(
      props.scenarioId,
      body as JiraIssueBody,
    )
    return { kind: 'single-success', result }
  }
  // bulk: scenario_ids 명시되어 있으면 body에 같이 실어 보냄
  const bulkBody: JiraBulkBody = {
    ...(body as JiraBulkBody),
    ...(props.scenarioIds && props.scenarioIds.length > 0
      ? { scenario_ids: props.scenarioIds }
      : null),
  }
  const trigger = await jiraApi.issueBulk(props.reportId, bulkBody)
  return { kind: 'bulk-triggered', trigger }
}

// ─── Component ───────────────────────────────────────────────
export default function JiraConnectModal(props: Props) {
  const { open, onClose } = props
  const [phase, setPhase] = useState<Phase>('probing')
  // caseType은 디버깅 / 추후 분기 확장용. 현재는 phase 가 케이스를 곧 표현.
  const [, setCaseType] = useState<JiraCase | null>(null)
  const [fatalMessage, setFatalMessage] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const [settingsForm, setSettingsForm] = useState<SettingsForm>({
    email: '',
    api_token: '',
  })
  const [reportFieldsForm, setReportFieldsForm] = useState<ReportFieldsForm>({
    base_url: '',
    project_key: '',
    issue_type: 'Task',
  })

  const [singleResult, setSingleResult] = useState<JiraIssueResult | null>(null)
  const [bulkStatus, setBulkStatus] = useState<JiraBulkJobStatus | null>(null)
  const [bulkTotal, setBulkTotal] = useState<number | null>(null)

  // 추적 관리 — 모달 닫히면 즉시 중단
  const cancelledRef = useRef(false)
  // 폴링 단독 stop/start 토글 — WS onConnect 시 stop, onClose/onError 시 재시작
  const pollingActiveRef = useRef(false)
  // 활성 WS 클라이언트 (deactivate 용)
  const wsClientRef = useRef<Client | null>(null)
  // SUMMARY 또는 폴링 COMPLETED 도달 후 중복 호출 방지
  const doneHandledRef = useRef(false)
  // 정상 동선에서 onIssued/onBulkDone 콜백을 호출하기 위해 prop 을 ref 로 보관
  const propsRef = useRef(props)
  useEffect(() => {
    propsRef.current = props
  }, [props])

  // 발급 시도 — 빈 body 로 시작하고, 400 응답이면 케이스 판별 + 폼 단계로
  const doProbe = async (body: JiraIssueBody | JiraBulkBody) => {
    try {
      const outcome = await triggerIssue(propsRef.current, body)
      if (cancelledRef.current) return
      if (outcome.kind === 'single-success') {
        setSingleResult(outcome.result)
        setPhase('done')
        if (propsRef.current.mode === 'single') {
          propsRef.current.onIssued?.({
            scenarioId: propsRef.current.scenarioId,
            result: outcome.result,
          })
        }
        return
      }
      // bulk-triggered → WS 구독 + 폴링 안전망 동시 시작
      setBulkTotal(outcome.trigger.total)
      setPhase('bulk-polling')
      startTracking(outcome.trigger.job_id)
    } catch (err) {
      if (cancelledRef.current) return
      handleIssueError(err)
    }
  }

  const handleIssueError = (err: unknown) => {
    // attachAuthInterceptors 가 axios 에러를 plain Error 로 변환해서 reject 하므로
    // axios.isAxiosError 체크는 무의미. 메시지 키워드로만 분기.
    const message = extractMessage(err, '발급 실패')
    const c = detectJiraCase(message)
    // eslint-disable-next-line no-console
    console.log('[Jira] error message:', message, 'detected case:', c)
    if (c === 'NEED_SETTINGS') {
      setCaseType(c)
      setPhase('need-settings')
      return
    }
    if (c === 'NEED_REPORT_FIELDS') {
      setCaseType(c)
      setPhase('need-report-fields')
      return
    }
    setFatalMessage(message)
    setPhase('fatal')
  }

  // settings PUT 제출 → 성공 시 다시 probe
  const handleSubmitSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    setPhase('saving-settings')
    try {
      await jiraApi.updateSettings({
        email: settingsForm.email.trim(),
        api_token: settingsForm.api_token.trim(),
      })
      if (cancelledRef.current) return
      // 재시도 — 이번엔 NEED_REPORT_FIELDS 거나 즉시 성공
      setPhase('probing')
      void doProbe({})
    } catch (err) {
      if (cancelledRef.current) return
      setFormError(extractMessage(err, '계정 등록 실패'))
      setPhase('need-settings')
    }
  }

  // report fields 폼 제출 → 발급 POST 재시도
  const handleSubmitReportFields = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    setPhase('issuing')
    const body = {
      base_url: reportFieldsForm.base_url.trim(),
      project_key: reportFieldsForm.project_key.trim(),
      issue_type: reportFieldsForm.issue_type || 'Task',
    }
    try {
      const outcome = await triggerIssue(propsRef.current, body)
      if (cancelledRef.current) return
      if (outcome.kind === 'single-success') {
        setSingleResult(outcome.result)
        setPhase('done')
        if (propsRef.current.mode === 'single') {
          propsRef.current.onIssued?.({
            scenarioId: propsRef.current.scenarioId,
            result: outcome.result,
          })
        }
        return
      }
      setBulkTotal(outcome.trigger.total)
      setPhase('bulk-polling')
      startTracking(outcome.trigger.job_id)
    } catch (err) {
      if (cancelledRef.current) return
      // 폼 단계에서의 에러는 폼에 다시 노출
      setFormError(extractMessage(err, '발급 실패'))
      setPhase('need-report-fields')
    }
  }

  // ─── Bulk 진행률 추적: WS 우선 + 폴링 fallback ────────────
  // WS onConnect 받으면 폴링 stop. WS 끊김/에러 시 폴링 재시작.
  // 두 채널 모두 같은 setBulkStatus 를 호출하므로 race 발생해도 데이터는 결국 수렴.
  const finalizeDone = (final: JiraBulkJobStatus) => {
    if (doneHandledRef.current) return
    doneHandledRef.current = true
    setBulkStatus(final)
    setPhase('done')
    pollingActiveRef.current = false
    wsClientRef.current?.deactivate()
    wsClientRef.current = null
    if (propsRef.current.mode === 'bulk') {
      propsRef.current.onBulkDone?.(final)
    }
  }

  // WS SCENARIO_COMPLETED → results 누적 + counts 재계산
  const mergeScenarioEvent = (
    prev: JiraBulkJobStatus | null,
    e: JiraBulkScenarioCompletedEvent,
    jobId: string,
  ): JiraBulkJobStatus => {
    const base: JiraBulkJobStatus =
      prev ?? {
        job_id: jobId,
        status: 'RUNNING',
        total: e.total,
        done: 0,
        success_count: 0,
        skipped_count: 0,
        failed_count: 0,
        results: [],
      }
    const newResult: JiraBulkScenarioResult = {
      scenario_id: e.scenario_id,
      status: e.status,
      key: e.key,
      url: e.url,
      error: e.error,
    }
    const idx = base.results.findIndex((r) => r.scenario_id === e.scenario_id)
    const nextResults =
      idx >= 0
        ? base.results.map((r, i) => (i === idx ? newResult : r))
        : [...base.results, newResult]
    return {
      ...base,
      total: e.total,
      done: e.done,
      success_count: nextResults.filter((r) => r.status === 'SUCCESS').length,
      skipped_count: nextResults.filter((r) => r.status === 'SKIPPED').length,
      failed_count: nextResults.filter((r) => r.status === 'FAILED').length,
      results: nextResults,
    }
  }

  const applySummary = (
    prev: JiraBulkJobStatus | null,
    e: JiraBulkSummaryEvent,
    jobId: string,
  ): JiraBulkJobStatus => ({
    ...(prev ?? {
      job_id: jobId,
      status: 'RUNNING',
      results: [] as JiraBulkScenarioResult[],
      total: e.total,
      done: 0,
      success_count: 0,
      skipped_count: 0,
      failed_count: 0,
    }),
    status: 'COMPLETED',
    total: e.total,
    done: e.done,
    success_count: e.success_count,
    skipped_count: e.skipped_count,
    failed_count: e.failed_count,
  })

  const startTracking = (jobId: string) => {
    doneHandledRef.current = false

    // 1) WS 구독
    wsClientRef.current = subscribeJiraBulkJob(jobId, {
      onConnect: () => {
        // WS 활성화 — 폴링은 부담 줄이기 위해 stop. 끊기면 onClose 에서 재시작.
        pollingActiveRef.current = false
      },
      onScenarioCompleted: (e) => {
        if (cancelledRef.current || doneHandledRef.current) return
        if (propsRef.current.mode === 'bulk') {
          propsRef.current.onBulkScenarioDone?.({
            scenario_id: e.scenario_id,
            status: e.status,
            key: e.key,
            url: e.url,
            error: e.error,
          })
        }
        setBulkStatus((prev) => mergeScenarioEvent(prev, e, jobId))
      },
      onSummary: (e) => {
        if (cancelledRef.current || doneHandledRef.current) return
        setBulkStatus((prev) => {
          const finalStatus = applySummary(prev, e, jobId)
          // setState 콜백 안에서 finalize 호출 — finalStatus 를 그대로 사용.
          // (state 갱신과 별도로 onBulkDone 도 같은 값으로 호출하기 위함)
          queueMicrotask(() => finalizeDone(finalStatus))
          return finalStatus
        })
      },
      onError: () => {
        if (cancelledRef.current || doneHandledRef.current) return
        // WS 실패 → 폴링 켜기 (이미 켜져있으면 그대로)
        if (!pollingActiveRef.current) startPollingLoop(jobId)
      },
      onWebSocketClose: () => {
        if (cancelledRef.current || doneHandledRef.current) return
        if (!pollingActiveRef.current) startPollingLoop(jobId)
      },
    })

    // 2) 폴링 안전망 — WS onConnect 가 빨리 오면 곧 stop 된다.
    startPollingLoop(jobId)
  }

  const startPollingLoop = (jobId: string) => {
    if (pollingActiveRef.current) return
    pollingActiveRef.current = true
    void pollLoop(jobId)
  }

  const pollLoop = async (jobId: string) => {
    while (
      pollingActiveRef.current &&
      !cancelledRef.current &&
      !doneHandledRef.current
    ) {
      try {
        const status = await jiraApi.getBulkJobStatus(jobId)
        if (cancelledRef.current || doneHandledRef.current) return
        // 폴링은 항상 results 전체를 들고 와서 안전하게 덮어씌움.
        // WS 누적값보다 더 완전한 경우 동기화에 유리.
        setBulkStatus(status)
        if (status.status === 'COMPLETED') {
          finalizeDone(status)
          return
        }
      } catch (err) {
        if (cancelledRef.current || doneHandledRef.current) return
        const msg = extractMessage(err, '')
        // interceptor 가 status 정보를 날리므로 message 키워드로 404/만료 판별.
        if (/not found/i.test(msg) || /만료/.test(msg) || /존재하지 않/.test(msg)) {
          setFatalMessage('일괄 발급 작업이 만료되었거나 존재하지 않습니다.')
          setPhase('fatal')
          pollingActiveRef.current = false
          return
        }
        // 그 외 일시 오류는 다음 tick 에서 재시도
      }
      await new Promise((r) => window.setTimeout(r, POLL_INTERVAL_MS))
    }
  }

  // open 변경 시 초기화 + probe 시작
  useEffect(() => {
    if (!open) {
      cancelledRef.current = true
      pollingActiveRef.current = false
      wsClientRef.current?.deactivate()
      wsClientRef.current = null
      return
    }
    cancelledRef.current = false
    pollingActiveRef.current = false
    doneHandledRef.current = false
    setPhase('probing')
    setCaseType(null)
    setFatalMessage(null)
    setFormError(null)
    setSingleResult(null)
    setBulkStatus(null)
    setBulkTotal(null)
    setSettingsForm({ email: '', api_token: '' })
    setReportFieldsForm({ base_url: '', project_key: '', issue_type: 'Task' })
    void doProbe({})

    return () => {
      cancelledRef.current = true
      pollingActiveRef.current = false
      wsClientRef.current?.deactivate()
      wsClientRef.current = null
    }
    // open 만 트리거. props 의 mode/scenarioId/reportId 는 ref 로 안정성 보장.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // ─── Render ────────────────────────────────────────────────
  const modalTitle =
    props.title ?? (props.mode === 'bulk' ? 'JIRA 일괄 발급' : 'JIRA 티켓 발급')

  return (
    <Modal open={open} onClose={onClose} title={modalTitle}>
      {phase === 'probing' && <SpinnerView text="발급 상태 확인 중..." />}
      {phase === 'saving-settings' && <SpinnerView text="계정 정보 저장 중..." />}
      {phase === 'issuing' && <SpinnerView text="발급 중..." />}

      {phase === 'fatal' && <FatalView message={fatalMessage} onClose={onClose} />}

      {phase === 'need-settings' && (
        <SettingsFormView
          form={settingsForm}
          setForm={setSettingsForm}
          error={formError}
          onSubmit={handleSubmitSettings}
          onCancel={onClose}
        />
      )}

      {phase === 'need-report-fields' && (
        <ReportFieldsFormView
          form={reportFieldsForm}
          setForm={setReportFieldsForm}
          error={formError}
          onSubmit={handleSubmitReportFields}
          onCancel={onClose}
        />
      )}

      {phase === 'bulk-polling' && (
        <BulkProgressView status={bulkStatus} total={bulkTotal} />
      )}

      {phase === 'done' && (
        <DoneView single={singleResult} bulk={bulkStatus} onClose={onClose} />
      )}
    </Modal>
  )
}

// ─── Subviews ────────────────────────────────────────────────
function SpinnerView({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-8">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
      <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
        {text}
      </span>
    </div>
  )
}

function FatalView({
  message,
  onClose,
}: {
  message: string | null
  onClose: () => void
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <p className="text-sm font-semibold text-status-err">발급할 수 없습니다</p>
      <p className="text-xs text-ink-mute break-words">
        {message ?? '알 수 없는 오류'}
      </p>
      <Button type="button" variant="ghost" onClick={onClose}>
        닫기
      </Button>
    </div>
  )
}

interface SettingsFormProps {
  form: SettingsForm
  setForm: React.Dispatch<React.SetStateAction<SettingsForm>>
  error: string | null
  onSubmit: (e: React.FormEvent) => void
  onCancel: () => void
}

function SettingsFormView({
  form,
  setForm,
  error,
  onSubmit,
  onCancel,
}: SettingsFormProps) {
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <p className="text-xs text-ink-mute">
        JIRA 연동이 처음입니다. Atlassian 계정 정보를 입력해주세요.
      </p>

      {error && (
        <div className="rounded-lg bg-[rgba(255,134,153,0.08)] px-3 py-2 text-sm text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)] break-words">
          {error}
        </div>
      )}

      <Input
        label="Email"
        type="email"
        placeholder="example@example.com"
        value={form.email}
        onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
        required
        autoComplete="email"
      />
      <Input
        label="API Token"
        type="password"
        placeholder="Atlassian API 토큰"
        value={form.api_token}
        onChange={(e) => setForm((p) => ({ ...p, api_token: e.target.value }))}
        required
        autoComplete="off"
        hint="id.atlassian.com 에서 발급"
      />

      <div className="mt-2 flex gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} fullWidth>
          취소
        </Button>
        <Button type="submit" fullWidth>
          저장 후 계속
        </Button>
      </div>
    </form>
  )
}

interface ReportFieldsFormProps {
  form: ReportFieldsForm
  setForm: React.Dispatch<React.SetStateAction<ReportFieldsForm>>
  error: string | null
  onSubmit: (e: React.FormEvent) => void
  onCancel: () => void
}

function ReportFieldsFormView({
  form,
  setForm,
  error,
  onSubmit,
  onCancel,
}: ReportFieldsFormProps) {
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <p className="text-xs text-ink-mute">
        이 보고서에서 처음 발급합니다. 워크스페이스 정보를 입력해주세요.
      </p>

      {error && (
        <div className="rounded-lg bg-[rgba(255,134,153,0.08)] px-3 py-2 text-sm text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)] break-words">
          {error}
        </div>
      )}

      <Input
        label="Base URL"
        type="url"
        placeholder="https://example.atlassian.net"
        value={form.base_url}
        onChange={(e) => setForm((p) => ({ ...p, base_url: e.target.value }))}
        required
      />
      <Input
        label="Project Key"
        placeholder="예: AUTO"
        value={form.project_key}
        onChange={(e) => setForm((p) => ({ ...p, project_key: e.target.value }))}
        required
      />

      <div className="flex flex-col gap-1">
        <span className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">
          Issue Type
        </span>
        <div className="flex gap-2">
          {(['Task', 'Bug'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setForm((p) => ({ ...p, issue_type: t }))}
              className={`flex-1 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${
                form.issue_type === t
                  ? 'bg-[rgba(140,205,255,0.2)] text-white shadow-[inset_0_0_0_1px_rgba(180,220,255,0.55)]'
                  : 'bg-transparent text-ink-mute shadow-[inset_0_0_0_1px_rgba(180,220,255,0.2)] hover:text-white'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2 flex gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} fullWidth>
          취소
        </Button>
        <Button type="submit" fullWidth>
          발급하기
        </Button>
      </div>
    </form>
  )
}

function BulkProgressView({
  status,
  total,
}: {
  status: JiraBulkJobStatus | null
  total: number | null
}) {
  const totalCount = status?.total ?? total ?? 0
  const done = status?.done ?? 0
  const pct = totalCount > 0 ? Math.round((done / totalCount) * 100) : 0
  return (
    <div className="flex flex-col gap-4 py-2">
      <div className="flex items-center gap-3">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
        <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
          일괄 발급 중... {done} / {totalCount}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full bg-accent transition-[width] duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
      {status && (
        <div className="grid grid-cols-3 gap-2 font-mono text-xs">
          <div className="rounded-md bg-[rgba(168,255,217,0.08)] px-2 py-1.5 text-center text-status-ok shadow-[inset_0_0_0_1px_rgba(168,255,217,0.25)]">
            성공 {status.success_count}
          </div>
          <div className="rounded-md bg-white/[0.04] px-2 py-1.5 text-center text-ink-mute shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]">
            스킵 {status.skipped_count}
          </div>
          <div className="rounded-md bg-[rgba(255,134,153,0.08)] px-2 py-1.5 text-center text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.25)]">
            실패 {status.failed_count}
          </div>
        </div>
      )}
    </div>
  )
}

function DoneView({
  single,
  bulk,
  onClose,
}: {
  single: JiraIssueResult | null
  bulk: JiraBulkJobStatus | null
  onClose: () => void
}) {
  if (single) {
    const isExisting = single.id === null
    return (
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[rgba(168,255,217,0.12)] shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3)]">
          <svg
            className="h-6 w-6 text-status-ok"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <p className="text-sm text-ink-soft">
          {isExisting ? '이미 발급된 이슈입니다' : '발급 완료'}
        </p>
        <a
          href={single.url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-mono text-base font-bold text-accent hover:underline"
        >
          {single.key} ↗
        </a>
        <Button type="button" onClick={onClose} fullWidth>
          닫기
        </Button>
      </div>
    )
  }

  if (bulk) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-9 w-9 items-center justify-center rounded-full ${
              bulk.failed_count === 0
                ? 'bg-[rgba(168,255,217,0.12)] shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3)]'
                : 'bg-[rgba(255,134,153,0.12)] shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]'
            }`}
          >
            {bulk.failed_count === 0 ? (
              <svg
                className="h-5 w-5 text-status-ok"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            ) : (
              <svg
                className="h-5 w-5 text-status-err"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 9v4m0 4h.01M5 19h14a2 2 0 001.7-3L13.7 4a2 2 0 00-3.4 0L3.3 16A2 2 0 005 19z"
                />
              </svg>
            )}
          </div>
          <div className="text-sm font-semibold text-white">
            {bulk.failed_count === 0
              ? `일괄 발급 완료 · ${bulk.success_count}건`
              : `${bulk.success_count}건 성공 / ${bulk.failed_count}건 실패`}
            {bulk.skipped_count > 0 ? ` · ${bulk.skipped_count}건 스킵` : ''}
          </div>
        </div>

        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
          {bulk.results.map((r) => (
            <li
              key={r.scenario_id}
              className="rounded-lg bg-white/[0.02] px-3 py-2 text-xs shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-ink-mute">
                  SC-{String(r.scenario_id).padStart(2, '0')}
                </span>
                {r.status === 'SUCCESS' && r.url && r.key ? (
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono font-semibold text-accent hover:underline"
                  >
                    {r.key} ↗
                  </a>
                ) : r.status === 'SKIPPED' ? (
                  <span className="font-mono text-ink-mute">스킵</span>
                ) : (
                  <span className="font-mono text-status-err">실패</span>
                )}
              </div>
              {r.error && (
                <div className="mt-1 break-words text-[11px] text-status-err/90">
                  {r.error}
                </div>
              )}
            </li>
          ))}
        </ul>

        <Button type="button" onClick={onClose} fullWidth>
          닫기
        </Button>
      </div>
    )
  }

  return null
}
