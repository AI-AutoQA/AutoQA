import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import {
  qaApi,
  type GeneratedScenario,
  type GeneratedScenarioSuite,
  type ScenarioStep,
} from '@/api/qaApi'
import { REPORT_ID_KEY } from '@/api/qaWs'

interface ScenarioLocationState {
  reportId?: string
  url?: string
}

const STEP_TYPE_LABELS: Record<string, string> = {
  goto: 'GOTO',
  click: 'CLICK',
  fill: 'FILL',
  press: 'PRESS',
  expect: 'EXPECT',
  capture: 'CAPTURE',
  select: 'SELECT',
}

function stepTypeLabel(type: string): string {
  return STEP_TYPE_LABELS[type] ?? type.toUpperCase()
}

function formatStepDetail(step: ScenarioStep): string {
  switch (step.type) {
    case 'goto':
      return step.url ?? '—'
    case 'click':
      return step.targetRef?.nodeId ?? '—'
    case 'fill':
      return `${step.targetRef?.nodeId ?? '—'} ← ${
        step.input?.valueTemplate ?? step.input?.value ?? ''
      }`
    case 'press':
      return `${step.targetRef?.nodeId ?? '—'} · key=${step.key ?? ''}`
    case 'expect':
      if (step.assertion) {
        const v =
          typeof step.assertion.value === 'object'
            ? JSON.stringify(step.assertion.value)
            : String(step.assertion.value)
        return `${step.assertion.matcher} → ${v}`
      }
      return '—'
    case 'capture':
      return `${step.targetRef?.nodeId ?? '—'} · ${
        step.capture?.kind ?? ''
      } → ${step.capture?.saveAs ?? ''}`
    case 'select':
      return `${step.targetRef?.nodeId ?? '—'} ← ${
        step.input?.value ?? step.input?.valueTemplate ?? ''
      }`
    default:
      return step.targetRef?.nodeId ?? '—'
  }
}

function shortScenarioId(id: string): string {
  const m = id.match(/(\d+)$/)
  if (m) return m[1].padStart(2, '0')
  return id.slice(-3)
}

function getEntryUrl(s: GeneratedScenario): string {
  return s.preconditions[0]?.url ?? '—'
}

export default function QAScenarioPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state ?? {}) as ScenarioLocationState
  const reportId =
    locState.reportId ??
    (typeof window !== 'undefined' ? sessionStorage.getItem(REPORT_ID_KEY) : null)

  const [suite, setSuite] = useState<GeneratedScenarioSuite | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [executing, setExecuting] = useState(false)
  const [executeError, setExecuteError] = useState<string | null>(null)
  const [abortConfirmOpen, setAbortConfirmOpen] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [abortError, setAbortError] = useState<string | null>(null)

  useEffect(() => {
    if (!reportId) {
      setLoading(false)
      setLoadError('reportId가 없습니다. 분석 페이지에서 다시 시작해주세요.')
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    qaApi
      .getScenariosPreview(reportId)
      .then((data) => {
        if (cancelled) return
        setSuite(data)
        if (data.scenarios.length > 0) {
          setActiveId(data.scenarios[0].scenarioId)
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setLoadError(
          e instanceof Error ? e.message : '시나리오를 불러오지 못했습니다.',
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reportId])

  const scenarios = suite?.scenarios ?? []
  const activeScenario = useMemo(
    () => scenarios.find((s) => s.scenarioId === activeId) ?? null,
    [scenarios, activeId],
  )

  const groupedScenarios = useMemo(() => {
    const groups: { url: string; items: GeneratedScenario[] }[] = []
    const indexByUrl = new Map<string, number>()
    for (const s of scenarios) {
      const url = getEntryUrl(s)
      const idx = indexByUrl.get(url)
      if (idx == null) {
        indexByUrl.set(url, groups.length)
        groups.push({ url, items: [s] })
      } else {
        groups[idx].items.push(s)
      }
    }
    return groups
  }, [scenarios])

  const handleExecute = async () => {
    if (!reportId) {
      setExecuteError('reportId가 없습니다. 분석 페이지에서 다시 시작해주세요.')
      return
    }
    if (executing) return
    setExecuting(true)
    setExecuteError(null)
    try {
      await qaApi.execute({ report_id: reportId, test_browser: 'chromium' })
      navigate(`/qa/progress/${reportId}`, {
        state: { reportId, url: locState.url },
      })
    } catch (e: unknown) {
      setExecuteError(e instanceof Error ? e.message : 'QA 실행을 시작하지 못했습니다.')
    } finally {
      setExecuting(false)
    }
  }

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      <div className="scen-wrap">
        {/* LEFT: scenario list */}
        <Card padding="none" className="scen-list">
          <div className="section-head">
            <div>
              <div className="section-title">생성된 QA 시나리오</div>
              {suite?.meta && (
                <div className="scen-suite-sub" title={suite.meta.description}>
                  {suite.meta.title}
                </div>
              )}
            </div>
            <div className="section-meta">
              {scenarios.length} SCENARIOS · {groupedScenarios.length} PAGES
            </div>
          </div>

          {loading ? (
            <div className="scen-detail-empty">
              <div className="scen-detail-empty-title">불러오는 중...</div>
            </div>
          ) : loadError ? (
            <div className="scen-detail-empty">
              <div className="scen-detail-empty-title">불러오기 실패</div>
              <div className="scen-detail-empty-sub">{loadError}</div>
            </div>
          ) : scenarios.length === 0 ? (
            <div className="scen-detail-empty">
              <div className="scen-detail-empty-title">시나리오가 없습니다</div>
            </div>
          ) : (
            <div className="scen-items">
              {groupedScenarios.map((group) => (
                <div key={group.url} className="scen-group">
                  <div className="scen-group-head">
                    <div className="scen-group-name">{group.url}</div>
                    <div className="scen-group-meta">
                      {group.items.length} SCENARIOS
                    </div>
                  </div>
                  {group.items.map((s) => {
                    const firstType = s.steps[0]?.type ?? 'goto'
                    return (
                      <div
                        key={s.scenarioId}
                        className={[
                          'scen-item',
                          activeId === s.scenarioId ? 'active' : '',
                        ].join(' ')}
                        onClick={() => setActiveId(s.scenarioId)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setActiveId(s.scenarioId)
                          }
                        }}
                      >
                        <div className="scen-num">{shortScenarioId(s.scenarioId)}</div>
                        <div className="scen-body">
                          <div className="scen-row-top">
                            <span className="scen-action">{stepTypeLabel(firstType)}</span>
                            <span className={`scen-priority p-${s.priority}`}>
                              {s.priority}
                            </span>
                          </div>
                          <div className="scen-desc">{s.title}</div>
                          {s.tags.length > 0 && (
                            <div className="scen-tags">
                              {s.tags.map((t) => (
                                <span key={t} className="scen-tag">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* RIGHT: detail panel + execute card */}
        <div className="scen-side">
          <Card padding="none" className="scen-info">
            {!activeScenario ? (
              <div className="scen-detail-empty">
                <div className="scen-detail-empty-icon">
                  <svg viewBox="0 0 48 48" fill="none" aria-hidden>
                    <rect
                      x="8"
                      y="10"
                      width="32"
                      height="28"
                      rx="3"
                      stroke="currentColor"
                      strokeWidth="2"
                      opacity="0.5"
                    />
                    <line
                      x1="14"
                      y1="18"
                      x2="34"
                      y2="18"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      opacity="0.5"
                    />
                    <line
                      x1="14"
                      y1="24"
                      x2="28"
                      y2="24"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      opacity="0.5"
                    />
                    <line
                      x1="14"
                      y1="30"
                      x2="32"
                      y2="30"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      opacity="0.5"
                    />
                  </svg>
                </div>
                <div className="scen-detail-empty-title">시나리오를 선택하세요</div>
                <div className="scen-detail-empty-sub">
                  왼쪽 목록에서 시나리오를 클릭하면
                  <br />
                  상세 동작 정보를 볼 수 있어요
                </div>
              </div>
            ) : (
              <div className="scen-detail-content">
                <div className="scen-detail-head">
                  <div className="scen-detail-num">
                    {shortScenarioId(activeScenario.scenarioId)}
                  </div>
                  <div className="scen-detail-titles">
                    <div className={`scen-detail-action p-${activeScenario.priority}`}>
                      {activeScenario.priority}
                    </div>
                    <div className="scen-detail-name">{activeScenario.title}</div>
                  </div>
                </div>

                {activeScenario.tags.length > 0 && (
                  <div className="scen-detail-tags">
                    {activeScenario.tags.map((t) => (
                      <span key={t} className="scen-tag">
                        {t}
                      </span>
                    ))}
                  </div>
                )}

                <div className="scen-detail-scroll">
                  {activeScenario.preconditions.length > 0 && (
                    <div className="sd-section">
                      <div className="sd-label">사전 조건</div>
                      <div className="sd-actions">
                        {activeScenario.preconditions.map((p) => (
                          <div key={p.stepId} className="sd-action-step">
                            <div className="sd-step-dot" />
                            <div className="sd-step-text">
                              <span className="sd-step-type">
                                {stepTypeLabel(p.type)}
                              </span>{' '}
                              {formatStepDetail(p)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="sd-section">
                    <div className="sd-label">실행 단계</div>
                    <div className="sd-actions">
                      {activeScenario.steps.map((s) => (
                        <div key={s.stepId} className="sd-action-step">
                          <div className="sd-step-dot" />
                          <div className="sd-step-text">
                            <span className="sd-step-type">
                              {stepTypeLabel(s.type)}
                            </span>{' '}
                            {formatStepDetail(s)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {Object.keys(activeScenario.data).length > 0 && (
                    <div className="sd-section">
                      <div className="sd-label">변수 데이터</div>
                      <div className="sd-actions">
                        {Object.entries(activeScenario.data).map(([k, v]) => (
                          <div key={k} className="sd-action-step">
                            <div className="sd-step-dot" />
                            <div className="sd-step-text">
                              <span className="sd-step-type">{k}</span>{' '}
                              {String(v)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>

          <Card padding="none" className="scen-execute-card">
            <div className="section-title">QA 실행</div>
            <div className="scen-execute-actions">
              <Button
                type="button"
                variant="danger"
                fullWidth
                disabled={executing}
                onClick={() => setAbortConfirmOpen(true)}
              >
                중단
              </Button>
              <Button
                type="button"
                variant="primary"
                fullWidth
                disabled={executing || scenarios.length === 0}
                onClick={handleExecute}
              >
                {executing ? '실행 요청 중...' : '시나리오 실행'}
              </Button>
            </div>
            {executeError && (
              <div
                style={{
                  marginTop: 10,
                  fontSize: 12,
                  color: 'var(--err)',
                  textAlign: 'center',
                }}
              >
                {executeError}
              </div>
            )}
          </Card>
        </div>
      </div>

      {abortConfirmOpen && (
        <AbortConfirmModal
          submitting={aborting}
          error={abortError}
          onCancel={() => {
            if (aborting) return
            setAbortError(null)
            setAbortConfirmOpen(false)
          }}
          onConfirm={async () => {
            if (aborting) return
            const cleanupAndGo = () => {
              if (typeof window !== 'undefined') {
                sessionStorage.removeItem(REPORT_ID_KEY)
                if (reportId) {
                  sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
                  sessionStorage.removeItem(`autoqa.progress.${reportId}`)
                }
              }
              setAbortConfirmOpen(false)
              navigate('/main')
            }
            if (!reportId) {
              cleanupAndGo()
              return
            }
            setAborting(true)
            setAbortError(null)
            try {
              await qaApi.cancel(reportId)
              cleanupAndGo()
            } catch (e: unknown) {
              const msg = e instanceof Error ? e.message : '중단 요청에 실패했습니다.'
              if (
                msg.includes('이미 종료') ||
                msg.includes('not found') ||
                msg.toLowerCase().includes('cancelled')
              ) {
                cleanupAndGo()
                return
              }
              setAbortError(msg)
            } finally {
              setAborting(false)
            }
          }}
        />
      )}
    </div>
  )
}

interface AbortConfirmModalProps {
  onCancel: () => void
  onConfirm: () => void
  submitting?: boolean
  error?: string | null
}

function AbortConfirmModal({
  onCancel,
  onConfirm,
  submitting = false,
  error = null,
}: AbortConfirmModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, submitting])

  return (
    <div
      className="modal-bg show"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel()
      }}
    >
      <div
        className="glass modal abort-confirm-modal"
        role="dialog"
        aria-modal
      >
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="modal-title">정말로 중단하시겠습니까?</div>
            <div className="abort-confirm-sub">
              진행 중인 분석을 중단하면 결과가 저장되지 않을 수 있습니다.
            </div>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onCancel}
            disabled={submitting}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        {error && (
          <div
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(255, 134, 153, 0.1)',
              boxShadow: 'inset 0 0 0 1px rgba(255, 134, 153, 0.3)',
              color: 'var(--err)',
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        <div className="abort-confirm-actions">
          <Button
            type="button"
            variant="ghost"
            fullWidth
            disabled={submitting}
            onClick={onCancel}
          >
            취소
          </Button>
          <Button
            type="button"
            variant="danger"
            fullWidth
            disabled={submitting}
            onClick={onConfirm}
          >
            {submitting ? '중단 중...' : '중단'}
          </Button>
        </div>
      </div>
    </div>
  )
}
