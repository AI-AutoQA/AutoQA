import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { connectQaSocket, type QaWsEvent, type QaExecuteDoneData, type QaExecuteFailedData } from '@/api/qaWs'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

type ActionType =
  | 'NAVIGATE'
  | 'VERIFY'
  | 'CLICK'
  | 'TYPE'
  | 'SUBMIT'
  | 'BRANCH'
  | 'SCROLL'
  | 'RETURN'
  | 'COMPLETE'

interface Step {
  action: ActionType
  desc: string
  meta: string
  target: string
}

interface Page {
  id: string
  name: string
  url: string
  steps: Step[]
}

const QA_PAGES: Page[] = [
  {
    id: 'home',
    name: '메인 페이지',
    url: '/',
    steps: [
      {
        action: 'NAVIGATE',
        desc: '메인 페이지 접속 및 초기 로딩 확인',
        meta: 'GET https://www.naver.com',
        target: 'top of page',
      },
      {
        action: 'VERIFY',
        desc: '로고, 검색창, 주요 네비게이션 요소 검증',
        meta: 'selector: #logo, #search-form, nav.gnb',
        target: 'logo, search-form',
      },
    ],
  },
  {
    id: 'search',
    name: '검색 페이지',
    url: '/search',
    steps: [
      {
        action: 'CLICK',
        desc: '검색 인풋 포커스',
        meta: 'input[name=query]',
        target: '@ 762, 264',
      },
      {
        action: 'TYPE',
        desc: '쿼리 "iron man" 입력',
        meta: 'input[name=query] · send keys "iron man"',
        target: '@ 762, 264',
      },
      {
        action: 'SUBMIT',
        desc: '검색 실행 후 결과 페이지 로딩',
        meta: 'expect url match /search.naver.com/ · 5s',
        target: 'submit button',
      },
    ],
  },
  {
    id: 'product',
    name: '상품 상세',
    url: '/product/1024',
    steps: [
      {
        action: 'BRANCH',
        desc: '첫 번째 검색 결과 클릭',
        meta: 'a.result-item:first-child',
        target: '@ 320, 412',
      },
      {
        action: 'SCROLL',
        desc: '페이지 하단까지 스크롤',
        meta: 'scrollTo bottom · wait for idle',
        target: 'document',
      },
      {
        action: 'VERIFY',
        desc: '레이지 로딩 컨텐츠 검증',
        meta: 'expect 30+ result items',
        target: 'result list',
      },
    ],
  },
  {
    id: 'profile',
    name: '마이페이지',
    url: '/profile',
    steps: [
      {
        action: 'RETURN',
        desc: '브라우저 뒤로가기',
        meta: 'history.back()',
        target: 'browser',
      },
      {
        action: 'VERIFY',
        desc: '이전 상태 복원 검증',
        meta: 'assert cached DOM',
        target: 'document',
      },
      {
        action: 'CLICK',
        desc: '프로필 메뉴 진입',
        meta: 'a.profile-menu',
        target: '@ 1820, 64',
      },
    ],
  },
  {
    id: 'final',
    name: '세션 마무리',
    url: '-',
    steps: [
      {
        action: 'COMPLETE',
        desc: '세션 종료 및 결과 수집',
        meta: 'collecting telemetry...',
        target: 'all',
      },
    ],
  },
]

type PageStatus = 'pending' | 'running' | 'pass' | 'warn' | 'err'

interface LogEntry {
  time: string
  text: string
  cls: '' | 'ok' | 'warn' | 'info'
}

interface PageState {
  id: string
  name: string
  url: string
  status: PageStatus
  pass: number
  warn: number
  err: number
  logs: LogEntry[]
  currentStep: FlatStep | null
  totalSteps: number
  completedSteps: number
}

interface FlatStep extends Step {
  idx: number
  pageIdx: number
  pageId: string
  pageName: string
  pageUrl: string
  stepInPage: number
}

const FLAT_STEPS: FlatStep[] = QA_PAGES.flatMap((p, pageIdx) =>
  p.steps.map((s, stepInPage) => ({
    ...s,
    idx: 0, // assigned below
    pageIdx,
    pageId: p.id,
    pageName: p.name,
    pageUrl: p.url,
    stepInPage,
  })),
).map((s, i) => ({ ...s, idx: i + 1 }))

const TOTAL = FLAT_STEPS.length

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatElapsed(seconds: number) {
  return `${pad2(Math.floor(seconds / 3600))}:${pad2(Math.floor(seconds / 60) % 60)}:${pad2(
    seconds % 60,
  )}`
}

export default function QAProgressPage() {
  const { jobId } = useParams()
  const navigate = useNavigate()

  const [pages, setPages] = useState<PageState[]>(() =>
    QA_PAGES.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      status: 'pending' as PageStatus,
      pass: 0,
      warn: 0,
      err: 0,
      logs: [],
      currentStep: null,
      totalSteps: p.steps.length,
      completedSteps: 0,
    })),
  )
  const [selectedPageIdx, setSelectedPageIdx] = useState(0)
  const [curStepIdx, setCurStepIdx] = useState(0)
  const [executed, setExecuted] = useState(0)
  const [passed, setPassed] = useState(0)
  const [warned, setWarned] = useState(0)
  const [errored, setErrored] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [completed, setCompleted] = useState(false)

  const [executeError, setExecuteError] = useState<string | null>(null)
  const [executeSummary, setExecuteSummary] = useState<QaExecuteDoneData | null>(null)
  const [expandedPages, setExpandedPages] = useState<Set<number>>(() => new Set([0]))
  const reportId = jobId ?? null
  const driveByWsRef = useRef<boolean>(!!reportId)
  driveByWsRef.current = !!reportId

  const startedAt = useRef(Date.now())
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  const userSelectedRef = useRef(false)
  const completedNotifiedRef = useRef(false)

  // ============ WebSocket subscription driven by reportId ============
  useEffect(() => {
    if (!reportId) return

    const handleExecute = (event: QaWsEvent) => {
      switch (event.eventType) {
        case 'EXECUTE_STARTED':
          // already showing the running UI; nothing to do
          break
        case 'QA_EXECUTE_DONE': {
          const data = event.data as QaExecuteDoneData | undefined
          if (data) {
            setExecuteSummary(data)
            setExecuted(data.totalScenarios)
            setPassed(data.passed)
            setWarned(data.partial)
            setErrored(data.failed)
          }
          setCompleted(true)
          break
        }
        case 'QA_EXECUTE_FAILED': {
          const data = event.data as QaExecuteFailedData | undefined
          setExecuteError(data?.errorMessage ?? event.message ?? 'QA 실행 실패')
          setCompleted(true)
          break
        }
      }
    }

    const client = connectQaSocket(reportId, {
      onExecute: handleExecute,
      onSubscribe: () => {
        setExecuteError(null)
      },
      onError: (e) => {
        setExecuteError(e instanceof Error ? e.message : 'WebSocket 오류')
      },
    })

    return () => {
      client.deactivate()
    }
  }, [reportId])

  // Elapsed clock
  useEffect(() => {
    if (completed) return
    const id = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt.current) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [completed])

  // Step ticker
  useEffect(() => {
    if (driveByWsRef.current) return
    if (curStepIdx >= TOTAL) {
      setCompleted(true)
      // Finalize any running pages
      setPages((prev) =>
        prev.map((p) => {
          if (p.status !== 'running') return p
          const next = p.err > 0 ? 'err' : p.warn > 0 ? 'warn' : 'pass'
          return { ...p, status: next }
        }),
      )
      return
    }

    const step = FLAT_STEPS[curStepIdx]
    const fmtT = () =>
      formatElapsed(Math.floor((Date.now() - startedAt.current) / 1000))

    // Mark page transitions on first step of a page
    if (step.stepInPage === 0) {
      setPages((prev) => {
        const next = prev.slice()
        // Finalize the previous page
        if (curStepIdx > 0) {
          const prevStep = FLAT_STEPS[curStepIdx - 1]
          const prevPage = next[prevStep.pageIdx]
          if (prevPage.status === 'running') {
            const finalStatus =
              prevPage.err > 0 ? 'err' : prevPage.warn > 0 ? 'warn' : 'pass'
            next[prevStep.pageIdx] = { ...prevPage, status: finalStatus }
          }
        }
        // Mark new page running
        const newPage = next[step.pageIdx]
        next[step.pageIdx] = {
          ...newPage,
          status: 'running',
          logs: [
            ...newPage.logs,
            { time: fmtT(), text: `▸ ${step.pageName} 진입 (${step.pageUrl})`, cls: '' },
          ],
        }
        return next
      })
      // Auto-follow running page if user hasn't manually picked another
      if (!userSelectedRef.current) {
        setSelectedPageIdx(step.pageIdx)
      }
    }

    // Push the step's "starting" log + set as current step on the page
    setPages((prev) => {
      const next = prev.slice()
      const p = next[step.pageIdx]
      next[step.pageIdx] = {
        ...p,
        currentStep: step,
        logs: [
          ...p.logs,
          {
            time: fmtT(),
            text: `STEP ${pad2(step.idx)} · ${step.action} · ${step.meta}`,
            cls: '',
          },
        ],
      }
      return next
    })

    // Outcome after a small delay
    const outcomeId = window.setTimeout(() => {
      const r = Math.random()
      let outcome: 'ok' | 'warn' | 'err'
      if (r < 0.07) outcome = 'err'
      else if (r < 0.22) outcome = 'warn'
      else outcome = 'ok'

      const tagText =
        outcome === 'err'
          ? `✗ ERROR · ${step.action.toLowerCase()} failed · timeout`
          : outcome === 'warn'
            ? `⚠ WARN · slow response (${(800 + Math.random() * 600) | 0}ms)`
            : `✓ ${step.action.toLowerCase()} succeeded`
      const cls: LogEntry['cls'] =
        outcome === 'err' ? 'warn' : outcome === 'warn' ? 'warn' : 'ok'

      setPages((prev) => {
        const next = prev.slice()
        const p = next[step.pageIdx]
        const nextPage: PageState = {
          ...p,
          completedSteps: p.completedSteps + 1,
          pass: p.pass + (outcome === 'ok' ? 1 : 0),
          warn: p.warn + (outcome === 'warn' ? 1 : 0),
          err: p.err + (outcome === 'err' ? 1 : 0),
          logs: [...p.logs, { time: fmtT(), text: tagText, cls }],
        }
        next[step.pageIdx] = nextPage
        return next
      })
      setExecuted((n) => n + 1)
      if (outcome === 'ok') setPassed((n) => n + 1)
      else if (outcome === 'warn') setWarned((n) => n + 1)
      else setErrored((n) => n + 1)
    }, 600)

    // Advance after 2.4s
    const advanceId = window.setTimeout(() => {
      setCurStepIdx((n) => n + 1)
    }, 2400)

    return () => {
      window.clearTimeout(outcomeId)
      window.clearTimeout(advanceId)
    }
  }, [curStepIdx])

  // Push a final completion log when scenario finishes
  useEffect(() => {
    if (!completed) return
    const fmtT = formatElapsed(elapsed)
    const lastPageIdx = FLAT_STEPS[TOTAL - 1].pageIdx
    setPages((prev) => {
      const next = prev.slice()
      const p = next[lastPageIdx]
      next[lastPageIdx] = {
        ...p,
        logs: [
          ...p.logs,
          {
            time: fmtT,
            text: `✓ scenario complete · ${TOTAL} steps executed`,
            cls: 'ok',
          },
        ],
      }
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completed])

  // Fire desktop notification when QA execution finishes (success or failure)
  useEffect(() => {
    if (!completed) return
    if (completedNotifiedRef.current) return
    if (typeof window === 'undefined' || !('Notification' in window)) return
    if (Notification.permission !== 'granted') return
    completedNotifiedRef.current = true
    const title = executeError ? 'QA 실행 실패' : 'QA 실행 완료'
    const body = executeError
      ? executeError
      : executeSummary
        ? `성공 ${executeSummary.passed} · 경고 ${executeSummary.partial} · 실패 ${executeSummary.failed} (총 ${executeSummary.totalScenarios})`
        : '결과 페이지에서 확인하세요.'
    try {
      const notification = new Notification(title, {
        body,
        icon: '/AutoQA_logo.png',
        tag: `qa-complete-${reportId}`,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        navigate(`/qa/result/${reportId ?? jobId ?? ''}`)
      }
    } catch {
      // ignore
    }
  }, [completed, executeError, executeSummary, reportId, jobId, navigate])

  // Auto-scroll feed list when selected page logs change
  const feedListRef = useRef<HTMLDivElement | null>(null)
  const visibleLogs = useMemo(
    () => pages[selectedPageIdx]?.logs ?? [],
    [pages, selectedPageIdx],
  )
  useEffect(() => {
    const el = feedListRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [visibleLogs])

  const selectedPage = pages[selectedPageIdx]
  const currentRunning = FLAT_STEPS[Math.min(curStepIdx, TOTAL - 1)]
  const currentLabel = completed
    ? `완료 · ${TOTAL} / ${TOTAL}`
    : `현재 단계 · ${pad2(currentRunning.idx)} / ${pad2(TOTAL)}`
  const currentName = completed ? '시나리오 실행 완료' : currentRunning.desc
  const progressPct = Math.min(100, Math.round((curStepIdx / TOTAL) * 100))

  const cpStep = selectedPage?.currentStep ?? null
  const cpAction = cpStep ? cpStep.action : 'PENDING'
  const cpDesc = cpStep
    ? cpStep.desc
    : `${selectedPage?.name ?? ''} · 아직 진행되지 않은 페이지`
  const cpMeta = cpStep
    ? cpStep.meta
    : `${selectedPage?.url ?? ''} · 적절한 시점에 시작됩니다`
  const cpTarget = cpStep ? cpStep.target : '—'

  const onSelectPage = (idx: number) => {
    userSelectedRef.current = true
    setSelectedPageIdx(idx)
  }

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      <div className="qalive-wrap">
        {/* Top status bar */}
        <Card padding="none" className="qalive-status">
          <div className="qalive-status-label">{currentLabel}</div>
          <div className="qalive-status-name">{currentName}</div>
          <div className="qalive-status-progress">
            <div className="qalive-status-bar">
              <i style={{ width: `${progressPct}%` }} />
            </div>
            <div className="qalive-status-time">
              <b>{formatElapsed(elapsed)}</b> ELAPSED
            </div>
          </div>
        </Card>

        <div className="qalive-grid">
          {/* LEFT: Stats + page list */}
          <Card padding="none" className="qalive-pages">
            <div className="section-head">
              <div className="section-title">진행 페이지</div>
              <div className="section-meta">
                {executed} / {TOTAL}
              </div>
            </div>

            <div className="qalive-stats-inline">
              <div className="qa-stat-mini">
                <div className="k">실행됨</div>
                <div className="v">{executed}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">성공</div>
                <div className="v ok">{passed}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">경고</div>
                <div className="v warn">{warned}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">오류</div>
                <div className="v err">{errored}</div>
              </div>
            </div>

            <div className="qalive-page-list">
              {pages.map((p, i) => {
                const isExpanded = expandedPages.has(i)
                const isActive = selectedPageIdx === i
                const onTogglePage = () => {
                  setExpandedPages((prev) => {
                    const next = new Set(prev)
                    if (next.has(i)) next.delete(i)
                    else next.add(i)
                    return next
                  })
                  onSelectPage(i)
                }
                const pageSteps = QA_PAGES[i]?.steps ?? []
                return (
                  <div
                    key={p.id}
                    className={[
                      'qa-page-group',
                      isExpanded ? 'expanded' : '',
                      isActive ? 'active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <button
                      type="button"
                      className="qa-page-item"
                      onClick={onTogglePage}
                      aria-expanded={isExpanded}
                    >
                      <span className={`qa-page-status ${p.status}`} />
                      <div className="qa-page-info">
                        <div className="qa-page-name">{p.name}</div>
                        <div className="qa-page-url">{p.url}</div>
                      </div>
                      <div className="qa-page-num">
                        {p.completedSteps}/{p.totalSteps}
                      </div>
                      <span className="qa-page-chev" aria-hidden>
                        ⌄
                      </span>
                    </button>
                    <div className="qa-step-list-wrap">
                      <div className="qa-step-list">
                        {pageSteps.map((s, si) => {
                          let stepStatus: PageStatus = 'pending'
                          if (si < p.completedSteps) stepStatus = 'pass'
                          else if (si === p.completedSteps && p.status === 'running')
                            stepStatus = 'running'
                          if (
                            p.status === 'err' &&
                            si === pageSteps.length - 1
                          )
                            stepStatus = 'err'
                          else if (
                            p.status === 'warn' &&
                            si === pageSteps.length - 1
                          )
                            stepStatus = 'warn'
                          return (
                            <div key={si} className="qa-step-row">
                              <span className={`qa-step-status ${stepStatus}`} />
                              <div className="qa-step-num">{pad2(si + 1)}</div>
                              <div className="qa-step-info">
                                <div className="qa-step-action">{s.action}</div>
                                <div className="qa-step-desc">{s.desc}</div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>

          {/* CENTER: Current work panel */}
          <Card padding="none" className="qalive-current-panel">
            <div className="section-head">
              <div className="section-title">페이지 분석</div>
              <div className="section-meta">실시간</div>
            </div>
            <div className="qalive-cp-action">{cpAction}</div>
            <div className="qalive-cp-desc">{cpDesc}</div>
            <div className="qalive-cp-meta">{cpMeta}</div>

            <div className="qalive-cp-frame">
              <div className="qalive-cp-overlay-tl">뷰포트 1920×1080</div>
              <div className="qalive-cp-overlay-br">{cpTarget}</div>
              {cpStep && (
                <div
                  className="qalive-cp-pulse"
                  style={{ left: '55%', top: '42%' }}
                />
              )}
              <div className="qalive-cp-frame-inner">
                <div className="qalive-cp-skeleton">
                  <div className="qa-sk qa-sk-bar" style={{ width: '18%' }} />
                  <div className="qa-sk qa-sk-bar qa-sk-input" />
                  <div className="qa-sk-row">
                    <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                    <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                    <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                    <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                  </div>
                  <div className="qa-sk qa-sk-bar" style={{ width: '42%' }} />
                  <div
                    className="qa-sk qa-sk-bar"
                    style={{ width: '78%', opacity: 0.4 }}
                  />
                  <div
                    className="qa-sk qa-sk-bar"
                    style={{ width: '55%', opacity: 0.4 }}
                  />
                </div>
              </div>
            </div>
          </Card>

          {/* RIGHT: Live log feed */}
          <div className="qalive-right">
            <Card padding="none" className="qalive-feed">
              <div className="section-head">
                <div className="section-title">실행 로그</div>
                <div className="live-pill">
                  <span className="live-dot" />
                  <span>LIVE</span>
                </div>
              </div>
              <div className="qalive-feed-list" ref={feedListRef}>
                {visibleLogs.length === 0 ? (
                  <div className="line empty">
                    [{selectedPage?.name ?? ''}] 아직 진행되지 않았어요. 잠시 뒤 다시
                    확인해 주세요.
                  </div>
                ) : (
                  visibleLogs.map((l, i) => (
                    <div
                      key={`${l.time}-${i}`}
                      className={['line', l.cls, i === visibleLogs.length - 1 ? 'new' : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      [{l.time}] {l.text}
                    </div>
                  ))
                )}
              </div>
              {executeError && (
                <div
                  style={{
                    marginTop: 8,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'rgba(255, 134, 153, 0.08)',
                    boxShadow: 'inset 0 0 0 1px rgba(255, 134, 153, 0.25)',
                    fontSize: 12,
                    color: 'var(--err)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  ⚠ {executeError}
                </div>
              )}
              <Button
                type="button"
                fullWidth
                disabled={!completed || !!executeError}
                className="qalive-done"
                onClick={() => navigate(`/qa/result/${jobId ?? '1'}`)}
              >
                {executeSummary
                  ? `완료 → (${executeSummary.passed}/${executeSummary.totalScenarios})`
                  : '완료 →'}
              </Button>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
