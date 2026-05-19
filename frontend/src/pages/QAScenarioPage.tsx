import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import {
  qaApi,
  type ScenarioListResponse,
  type StepView,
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
  select: 'SELECT',
  check: 'CHECK',
  uncheck: 'UNCHECK',
  waitFor: 'WAIT',
  scrollToElement: 'SCROLL→',
  scroll: 'SCROLL',
  expect: 'EXPECT',
  capture: 'CAPTURE',
}

function stepTypeLabel(type: string): string {
  return STEP_TYPE_LABELS[type] ?? type.toUpperCase()
}

function formatStepDetail(step: StepView): string {
  switch (step.type) {
    case 'goto':
      return step.url ?? '—'
    case 'fill':
    case 'select':
      return step.value ?? '—'
    case 'press':
      return step.key ? `key=${step.key}` : '—'
    case 'expect':
      if (!step.matcher) return '—'
      return step.value != null ? `${step.matcher} → ${step.value}` : step.matcher
    case 'capture':
    case 'waitFor':
      return step.kind ?? '—'
    case 'click':
    case 'check':
    case 'uncheck':
    case 'scroll':
    case 'scrollToElement':
      return ''
    default:
      return ''
  }
}

function shortIndex(idx: number): string {
  return String(idx + 1).padStart(2, '0')
}

function scenarioPageUrl(s: { steps: StepView[] }): string {
  const firstGoto = s.steps.find((step) => step.type === 'goto' && !!step.url)
  return firstGoto?.url ?? '—'
}

export default function QAScenarioPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state ?? {}) as ScenarioLocationState
  const reportId =
    locState.reportId ??
    (typeof window !== 'undefined' ? sessionStorage.getItem(REPORT_ID_KEY) : null)

  const [response, setResponse] = useState<ScenarioListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [executing, setExecuting] = useState(false)
  const [executeError, setExecuteError] = useState<string | null>(null)
  const [abortConfirmOpen, setAbortConfirmOpen] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [abortError, setAbortError] = useState<string | null>(null)

  const refetchScenarios = async (
    rid: string,
  ): Promise<ScenarioListResponse | null> => {
    try {
      const data = await qaApi.getScenariosPreview(rid)
      setResponse(data)
      return data
    } catch (e: unknown) {
      setLoadError(
        e instanceof Error ? e.message : '시나리오를 불러오지 못했습니다.',
      )
      return null
    }
  }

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
        // 디버그 — 백엔드 응답에 summary/stepDescriptions 실제로 오는지 확인
        // eslint-disable-next-line no-console
        console.log('[QA scenarios-preview] response:', {
          descriptionsReady: data.descriptionsReady,
          firstScenario: data.scenarios[0],
          hasSummary: !!data.scenarios[0]?.summary,
          hasStepDescriptions: Array.isArray(
            data.scenarios[0]?.stepDescriptions,
          ),
          allKeys: data.scenarios[0]
            ? Object.keys(data.scenarios[0])
            : [],
        })
        setResponse(data)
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

  // GMS 자연어 가공은 백엔드에서 READY_TO_EXECUTE 전이 전에 끝난다 (스펙 §1, §4).
  // 검토 페이지 진입 시점에는 description 이 이미 채워져 있거나, 드문 실패 케이스
  // (descriptionsReady=false)면 raw 만 들어온다. 별도 WS 구독/폴링 불필요.

  const scenarios = response?.scenarios ?? []
  const activeScenario = useMemo(
    () => scenarios.find((s) => s.scenarioId === activeId) ?? null,
    [scenarios, activeId],
  )

  // 페이지 URL 별로 시나리오를 그룹핑한다. 첫 goto step의 url을 페이지 키로 사용.
  // 시나리오 입력 순서를 유지하면서 URL 단위로 묶고, 전역 번호(01, 02 ...)를
  // scenarioId → index 맵으로 미리 계산해둔다.
  const grouped = useMemo(() => {
    const map = new Map<string, typeof scenarios>()
    scenarios.forEach((s) => {
      const url = scenarioPageUrl(s)
      const list = map.get(url) ?? []
      list.push(s)
      map.set(url, list)
    })
    return Array.from(map, ([url, items]) => ({
      url,
      items,
      stepCount: items.reduce((sum, it) => sum + it.stepCount, 0),
    }))
  }, [scenarios])
  const globalIndexById = useMemo(() => {
    const m = new Map<string, number>()
    scenarios.forEach((s, i) => m.set(s.scenarioId, i))
    return m
  }, [scenarios])

  const handleDelete = async (scenarioId: string) => {
    if (!reportId || deletingId) return
    setDeletingId(scenarioId)
    const prev = response
    // Optimistic update
    setResponse((r) =>
      r
        ? {
            ...r,
            scenarios: r.scenarios.filter((s) => s.scenarioId !== scenarioId),
            scenarioCount: Math.max(0, r.scenarioCount - 1),
          }
        : r,
    )
    if (activeId === scenarioId) {
      const next = scenarios.find((s) => s.scenarioId !== scenarioId) ?? null
      setActiveId(next ? next.scenarioId : null)
    }
    try {
      await qaApi.deleteScenario(reportId, scenarioId)
    } catch (e: unknown) {
      // 실패 시 서버 상태로 복구
      setResponse(prev)
      await refetchScenarios(reportId)
      // eslint-disable-next-line no-console
      console.error('[scenario-delete] failed', e)
    } finally {
      setDeletingId(null)
    }
  }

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
      if (typeof window !== 'undefined') {
        const startedAtMs = Date.now()
        const progressScenarios = scenarios.map((s) => ({
          scenarioId: s.scenarioId,
          title: s.title,
          url: scenarioPageUrl(s),
          steps: s.steps,
          status: 'pending',
          completedSteps: 0,
          currentStepIdx: null,
          durationMs: null,
          videoUrl: null,
        }))
        const firstUrl = progressScenarios[0]?.url
        sessionStorage.setItem(REPORT_ID_KEY, reportId)
        sessionStorage.setItem(
          `autoqa.progress.${reportId}`,
          JSON.stringify({
            scenarios: progressScenarios,
            logs: [],
            executeError: null,
            executeSummary: null,
            completed: false,
            elapsed: 0,
            expandedUrls: firstUrl ? [firstUrl] : [],
            selectedScenarioId: progressScenarios[0]?.scenarioId ?? null,
            currentScenarioId: null,
            startedAtMs,
          }),
        )
      }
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
              {response && (
                <div className="scen-suite-sub">
                  {response.status} · {response.scenarioCount}건
                </div>
              )}
            </div>
            <div className="section-meta">
              {scenarios.length} SCENARIOS · {grouped.length} PAGES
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
              {grouped.map((group) => (
                <div key={group.url} className="scen-group">
                  <div className="scen-group-head">
                    <div className="scen-group-name" title={group.url}>
                      {group.url}
                    </div>
                    <div className="scen-group-meta">
                      {group.items.length} SCENARIOS · {group.stepCount} STEPS
                    </div>
                  </div>
                  {group.items.map((s) => {
                    const firstType = s.steps[0]?.type ?? 'goto'
                    const isDeleting = deletingId === s.scenarioId
                    const globalIdx = globalIndexById.get(s.scenarioId) ?? 0
                    return (
                      <div
                        key={s.scenarioId}
                        className={[
                          'scen-item',
                          activeId === s.scenarioId ? 'active' : '',
                          isDeleting ? 'deleting' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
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
                        <div className="scen-num">{shortIndex(globalIdx)}</div>
                        <div className="scen-body">
                          <div className="scen-row-top">
                            <span className="scen-action">
                              {stepTypeLabel(firstType)}
                            </span>
                            <span className="scen-step-count">
                              {s.stepCount} STEPS
                            </span>
                          </div>
                          <div className="scen-desc">{s.title}</div>
                          {s.summary && (
                            <div
                              className="scen-summary"
                              style={{
                                marginTop: 4,
                                fontSize: 12,
                                color: 'rgba(230, 240, 255, 0.65)',
                                lineHeight: 1.4,
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                              }}
                            >
                              📝 {s.summary}
                            </div>
                          )}
                        </div>
                        <div className="scen-controls">
                          <button
                            type="button"
                            className="scen-icon-btn del"
                            title="삭제"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleDelete(s.scenarioId)
                            }}
                            disabled={isDeleting}
                            aria-label="시나리오 삭제"
                          >
                            ×
                          </button>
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
                  단계별 동작을 볼 수 있어요
                </div>
              </div>
            ) : (
              <div className="scen-detail-content">
                <div className="scen-detail-head">
                  <div className="scen-detail-num">
                    {shortIndex(
                      scenarios.findIndex(
                        (s) => s.scenarioId === activeScenario.scenarioId,
                      ),
                    )}
                  </div>
                  <div className="scen-detail-titles">
                    <div className="scen-detail-action">
                      {activeScenario.stepCount} STEPS
                    </div>
                    <div className="scen-detail-name">{activeScenario.title}</div>
                  </div>
                </div>

                <div className="scen-detail-scroll">
                  {activeScenario.summary && (
                    <div className="sd-section">
                      <div className="sd-label">📝 요약</div>
                      <div
                        style={{
                          padding: '10px 12px',
                          borderRadius: 8,
                          background: 'rgba(140, 205, 255, 0.06)',
                          boxShadow:
                            'inset 0 0 0 1px rgba(140, 205, 255, 0.18)',
                          fontSize: 13,
                          lineHeight: 1.55,
                          color: 'rgba(230, 240, 255, 0.88)',
                        }}
                      >
                        {activeScenario.summary}
                      </div>
                    </div>
                  )}

                  <div className="sd-section">
                    <div className="sd-label">실행 단계</div>
                    <div className="sd-actions">
                      {activeScenario.steps.map((s, i) => {
                        // GMS 가공된 자연어 설명이 있으면 우선 표시, 없으면 raw.
                        const natural = activeScenario.stepDescriptions?.[i]
                        const detail = natural ?? formatStepDetail(s)
                        return (
                          <div key={i} className="sd-action-step">
                            <div className="sd-step-dot" />
                            <div className="sd-step-text">
                              <span className="sd-step-type">
                                {stepTypeLabel(s.type)}
                              </span>{' '}
                              {detail}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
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

