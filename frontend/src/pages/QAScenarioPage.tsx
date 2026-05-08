import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import { qaApi } from '@/api/qaApi'
import { REPORT_ID_KEY } from '@/api/qaWs'

type ActionType =
  | 'NAVIGATE'
  | 'VERIFY'
  | 'CLICK'
  | 'SUBMIT'
  | 'BRANCH'
  | 'SCROLL'
  | 'RETURN'

interface ScenarioListItem {
  id: string
  action: ActionType
  desc: string
  meta: string
  pageId: string
  pageName: string
  pageUrl: string
}

interface ScenarioDetail {
  action: ActionType
  name: string
  actions: string[]
  selector: string
  events: string[]
  verify: string[]
  settings: [string, string][]
}

const SCENARIOS: ScenarioListItem[] = [
  {
    id: '01',
    action: 'NAVIGATE',
    desc: '메인 페이지 접속 및 초기 로딩 확인',
    meta: 'GET https://www.naver.com · timeout 10s',
    pageId: 'home',
    pageName: '메인 페이지',
    pageUrl: '/',
  },
  {
    id: '02',
    action: 'VERIFY',
    desc: '로고, 검색창, 주요 네비게이션 요소 렌더링 검증',
    meta: 'selector: #logo, #search-form, nav.gnb',
    pageId: 'home',
    pageName: '메인 페이지',
    pageUrl: '/',
  },
  {
    id: '03',
    action: 'CLICK',
    desc: '검색 인풋 포커스 · 쿼리 "iron man" 입력',
    meta: 'input[name=query] · send keys',
    pageId: 'search',
    pageName: '검색 페이지',
    pageUrl: '/search',
  },
  {
    id: '04',
    action: 'SUBMIT',
    desc: '검색 실행 후 결과 페이지 로딩 확인',
    meta: 'expect url match /search.naver.com/ · 5s',
    pageId: 'search',
    pageName: '검색 페이지',
    pageUrl: '/search',
  },
  {
    id: '05',
    action: 'BRANCH',
    desc: '첫 번째 검색 결과 클릭 · 외부 링크 분기',
    meta: 'a.result-item:first-child · handle new tab',
    pageId: 'search',
    pageName: '검색 페이지',
    pageUrl: '/search',
  },
  {
    id: '06',
    action: 'SCROLL',
    desc: '페이지 하단까지 스크롤 · 레이지 로딩 트리거',
    meta: 'scrollTo bottom · wait for idle',
    pageId: 'profile',
    pageName: '마이페이지',
    pageUrl: '/profile',
  },
  {
    id: '07',
    action: 'RETURN',
    desc: '브라우저 뒤로가기 · 이전 상태 복원 검증',
    meta: 'history.back() · assert cached DOM',
    pageId: 'profile',
    pageName: '마이페이지',
    pageUrl: '/profile',
  },
]

const SCENARIO_DETAIL: Record<string, ScenarioDetail> = {
  '01': {
    action: 'NAVIGATE',
    name: '메인 페이지 접속 및 초기 로딩 확인',
    actions: [
      'GET 요청 발송 → https://www.naver.com',
      'HTML 응답 수신 (HTTP 200 기대)',
      'DOMContentLoaded 이벤트 대기',
      'window.load 이벤트 발생까지 대기',
    ],
    selector: '',
    events: ['load', 'DOMContentLoaded', 'readystatechange'],
    verify: [
      'HTTP 응답 코드 200',
      'document.readyState === "complete"',
      'window.location.href 일치 검증',
      '주요 리소스 로딩 실패 0건',
    ],
    settings: [
      ['타임아웃', '10초'],
      ['리트라이', '2회'],
      ['캐시', '비활성'],
      ['User Agent', 'Chrome 124'],
    ],
  },
  '02': {
    action: 'VERIFY',
    name: '로고, 검색창, 주요 네비게이션 요소 렌더링 검증',
    actions: [
      'querySelector로 핵심 DOM 요소 확인',
      '각 요소의 visibility 상태 검사',
      '뷰포트 안에 위치하는지 좌표 계산',
      '스크린샷 촬영 후 비교',
    ],
    selector: '#logo, #search-form, nav.gnb, .footer',
    events: ['DOMSubtreeModified', 'transitionend'],
    verify: [
      '#logo 요소 존재 + 가시',
      '#search-form input 포커스 가능',
      'nav.gnb 항목 6개 이상',
      '레이아웃 시프트 점수 < 0.1 (CLS)',
    ],
    settings: [
      ['뷰포트', '1920 × 1080'],
      ['스크린샷', '활성'],
      ['시각적 회귀', '활성'],
      ['타임아웃', '5초'],
    ],
  },
  '03': {
    action: 'CLICK',
    name: '검색 인풋 포커스 · 쿼리 "iron man" 입력',
    actions: [
      'input[name=query] 요소 찾기',
      '마우스 클릭 시뮬레이션 (좌표 기반)',
      'focus 이벤트 발생 확인',
      '"iron man" 텍스트 한 글자씩 타이핑 (50ms 간격)',
    ],
    selector: 'input[name=query]',
    events: ['mousedown', 'focus', 'keydown', 'keyup', 'input'],
    verify: [
      'document.activeElement === input',
      'input.value === "iron man"',
      '자동완성 드롭다운 표시',
      '제안어 1개 이상 노출',
    ],
    settings: [
      ['타이핑 속도', '50ms / char'],
      ['포커스 검증', '활성'],
      ['IME 처리', '한영 자동'],
      ['타임아웃', '3초'],
    ],
  },
  '04': {
    action: 'SUBMIT',
    name: '검색 실행 후 결과 페이지 로딩 확인',
    actions: [
      '검색 폼 form.submit() 호출',
      'URL 변경 대기 (popstate)',
      '결과 페이지 DOM 로드 대기',
      '결과 카드 컨테이너 렌더링 확인',
    ],
    selector: 'form#search-form, ul.search-results',
    events: ['submit', 'beforeunload', 'load', 'popstate'],
    verify: [
      'URL이 /search.naver.com/ 패턴 매치',
      '검색 결과 카드 10개 이상',
      '페이지 타이틀에 검색어 포함',
      'TTI(Time to Interactive) < 3000ms',
    ],
    settings: [
      ['타임아웃', '5초'],
      ['네트워크', '빠른 4G'],
      ['페이지 로드 대기', '활성'],
      ['결과 캐시', '비활성'],
    ],
  },
  '05': {
    action: 'BRANCH',
    name: '첫 번째 검색 결과 클릭 · 외부 링크 분기',
    actions: [
      'a.result-item:first-child 셀렉터로 첫 결과 찾기',
      'href 속성에서 대상 URL 추출',
      '클릭 이벤트 발생',
      '새 탭 열림 감지 → 컨텍스트 전환',
      '외부 도메인 페이지 로드 검증',
    ],
    selector: 'a.result-item:first-child',
    events: ['click', 'window.open', 'visibilitychange'],
    verify: [
      '새 탭이 정상적으로 열림',
      '외부 페이지 HTTP 200',
      'rel="noopener" 속성 확인 (보안)',
      '원본 탭 컨텍스트 유지',
    ],
    settings: [
      ['새 탭 처리', '자동 추적'],
      ['외부 도메인 허용', '활성'],
      ['타임아웃', '8초'],
      ['리퍼러', '유지'],
    ],
  },
  '06': {
    action: 'SCROLL',
    name: '페이지 하단까지 스크롤 · 레이지 로딩 트리거',
    actions: [
      'window.scrollTo({top: document.body.scrollHeight})',
      'IntersectionObserver 트리거 대기',
      '레이지 이미지/컴포넌트 로딩 확인',
      'scroll idle 상태까지 대기 (300ms)',
    ],
    selector: 'window, .lazy-img',
    events: ['scroll', 'scrollend', 'intersect'],
    verify: [
      'window.scrollY === document.body.scrollHeight - clientHeight',
      '레이지 이미지 모두 로드 완료',
      '추가 콘텐츠 컨테이너 렌더링',
      '무한 스크롤 트리거 1회 이상 발생',
    ],
    settings: [
      ['스크롤 속도', 'auto'],
      ['idle 대기', '300ms'],
      ['중간 정지', '없음'],
      ['타임아웃', '6초'],
    ],
  },
  '07': {
    action: 'RETURN',
    name: '브라우저 뒤로가기 · 이전 상태 복원 검증',
    actions: [
      'history.back() 호출',
      'popstate 이벤트 대기',
      '이전 페이지 DOM 캐시 복원 확인',
      '폼 입력값 / 스크롤 위치 검증',
    ],
    selector: 'history, document',
    events: ['popstate', 'pageshow', 'hashchange'],
    verify: [
      'URL이 이전 상태로 정확히 복귀',
      'BFCache hit (pageshow.persisted === true)',
      '입력했던 검색어 복원',
      '스크롤 위치 자동 복원',
    ],
    settings: [
      ['BFCache 검증', '활성'],
      ['상태 복원', '필수'],
      ['타임아웃', '4초'],
      ['히스토리 깊이', '1'],
    ],
  },
}

const ACTION_OPTIONS: ActionType[] = [
  'NAVIGATE',
  'VERIFY',
  'CLICK',
  'SUBMIT',
  'BRANCH',
  'SCROLL',
  'RETURN',
]

type EditorMode =
  | { kind: 'create' }
  | { kind: 'edit'; id: string }

interface ScenarioLocationState {
  reportId?: string
  url?: string
}

export default function QAScenarioPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state ?? {}) as ScenarioLocationState
  const reportId =
    locState.reportId ??
    (typeof window !== 'undefined' ? localStorage.getItem(REPORT_ID_KEY) : null)
  const [scenarios, setScenarios] = useState<ScenarioListItem[]>(SCENARIOS)
  const [details, setDetails] = useState<Record<string, ScenarioDetail>>(SCENARIO_DETAIL)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [editorMode, setEditorMode] = useState<EditorMode | null>(null)
  const [executing, setExecuting] = useState(false)
  const [executeError, setExecuteError] = useState<string | null>(null)
  const [abortConfirmOpen, setAbortConfirmOpen] = useState(false)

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

  const detail = activeId ? details[activeId] : null

  const groupedScenarios = useMemo(() => {
    const groups: { pageId: string; pageName: string; pageUrl: string; items: ScenarioListItem[] }[] = []
    const indexByPage = new Map<string, number>()
    for (const s of scenarios) {
      const idx = indexByPage.get(s.pageId)
      if (idx == null) {
        indexByPage.set(s.pageId, groups.length)
        groups.push({ pageId: s.pageId, pageName: s.pageName, pageUrl: s.pageUrl, items: [s] })
      } else {
        groups[idx].items.push(s)
      }
    }
    return groups
  }, [scenarios])

  const renumber = (list: ScenarioListItem[]) =>
    list.map((s, i) => ({ ...s, id: String(i + 1).padStart(2, '0') }))

  const handleDelete = (id: string) => {
    setScenarios((prev) => {
      const filtered = prev.filter((s) => s.id !== id)
      const next = renumber(filtered)
      // Rebuild details with renumbered IDs
      setDetails((prevDetails) => {
        const newDetails: Record<string, ScenarioDetail> = {}
        filtered.forEach((s, i) => {
          const newId = String(i + 1).padStart(2, '0')
          if (prevDetails[s.id]) newDetails[newId] = prevDetails[s.id]
        })
        return newDetails
      })
      return next
    })
    if (activeId === id) setActiveId(null)
  }

  const handleSave = (
    list: { action: ActionType; desc: string; meta: string },
    detailFields: { name: string; selector: string },
  ) => {
    if (!editorMode) return
    if (editorMode.kind === 'create') {
      // Append new with auto-id, attach to last existing page (or "manual" if empty)
      setScenarios((prev) => {
        const newId = String(prev.length + 1).padStart(2, '0')
        const last = prev[prev.length - 1]
        const newItem: ScenarioListItem = {
          id: newId,
          ...list,
          pageId: last?.pageId ?? 'manual',
          pageName: last?.pageName ?? '수동 추가',
          pageUrl: last?.pageUrl ?? '-',
        }
        setDetails((prevDetails) => ({
          ...prevDetails,
          [newId]: {
            action: list.action,
            name: detailFields.name || list.desc,
            actions: ['(직접 추가한 시나리오)'],
            selector: detailFields.selector,
            events: [],
            verify: [],
            settings: [],
          },
        }))
        return [...prev, newItem]
      })
    } else {
      const id = editorMode.id
      setScenarios((prev) =>
        prev.map((s) => (s.id === id ? { ...s, ...list } : s)),
      )
      setDetails((prev) => {
        const cur = prev[id]
        if (!cur) return prev
        return {
          ...prev,
          [id]: {
            ...cur,
            action: list.action,
            name: detailFields.name || list.desc,
            selector: detailFields.selector,
          },
        }
      })
    }
    setEditorMode(null)
  }

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      <div className="scen-wrap">
        {/* LEFT: scenario list */}
        <Card padding="none" className="scen-list">
          <div className="section-head">
            <div className="section-title">생성된 QA 시나리오</div>
            <div className="section-meta">
              {scenarios.length} STEPS · {groupedScenarios.length} PAGES
            </div>
          </div>

          <div className="scen-items">
            {groupedScenarios.map((group) => (
              <div key={group.pageId} className="scen-group">
                <div className="scen-group-head">
                  <div className="scen-group-name">{group.pageName}</div>
                  <div className="scen-group-meta">
                    {group.pageUrl} · {group.items.length} STEPS
                  </div>
                </div>
                {group.items.map((s) => (
                  <div
                    key={s.id}
                    className={['scen-item', activeId === s.id ? 'active' : ''].join(' ')}
                    onClick={() => setActiveId(s.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setActiveId(s.id)
                      }
                    }}
                  >
                    <div className="scen-num">{s.id}</div>
                    <div className="scen-body">
                      <div className="scen-action">{s.action}</div>
                      <div className="scen-desc">{s.desc}</div>
                      <div className="scen-meta">{s.meta}</div>
                    </div>
                    <div className="scen-controls">
                      <button
                        type="button"
                        className="scen-icon-btn del"
                        title="삭제"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleDelete(s.id)
                        }}
                        aria-label="삭제"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>

        </Card>

        {/* RIGHT: detail panel + execute card */}
        <div className="scen-side">
          <Card padding="none" className="scen-info">
            {!detail ? (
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
                  <div className="scen-detail-num">{activeId}</div>
                  <div className="scen-detail-titles">
                    <div className={`scen-detail-action t-${detail.action}`}>
                      {detail.action}
                    </div>
                    <div className="scen-detail-name">{detail.name}</div>
                  </div>
                </div>

                <div className="scen-detail-scroll">
                  <div className="sd-section">
                    <div className="sd-label">동작 시퀀스</div>
                    <div className="sd-actions">
                      {detail.actions.map((a, i) => (
                        <div key={i} className="sd-action-step">
                          <div className="sd-step-dot" />
                          <div className="sd-step-text">{a}</div>
                        </div>
                      ))}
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
                disabled={executing}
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

      {editorMode && (
        <ScenarioEditorModal
          mode={editorMode}
          initial={
            editorMode.kind === 'edit'
              ? {
                  list: scenarios.find((s) => s.id === editorMode.id) ?? null,
                  detail: details[editorMode.id] ?? null,
                }
              : null
          }
          onCancel={() => setEditorMode(null)}
          onSave={handleSave}
        />
      )}

      {abortConfirmOpen && (
        <AbortConfirmModal
          onCancel={() => setAbortConfirmOpen(false)}
          onConfirm={() => {
            if (typeof window !== 'undefined') {
              localStorage.removeItem(REPORT_ID_KEY)
            }
            setAbortConfirmOpen(false)
            navigate('/main')
          }}
        />
      )}
    </div>
  )
}

interface AbortConfirmModalProps {
  onCancel: () => void
  onConfirm: () => void
}

function AbortConfirmModal({ onCancel, onConfirm }: AbortConfirmModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div
      className="modal-bg show"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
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
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="abort-confirm-actions">
          <Button type="button" variant="ghost" fullWidth onClick={onCancel}>
            취소
          </Button>
          <Button type="button" variant="danger" fullWidth onClick={onConfirm}>
            중단
          </Button>
        </div>
      </div>
    </div>
  )
}

interface ScenarioEditorModalProps {
  mode: EditorMode
  initial: {
    list: ScenarioListItem | null
    detail: ScenarioDetail | null
  } | null
  onCancel: () => void
  onSave: (
    list: { action: ActionType; desc: string; meta: string },
    detailFields: { name: string; selector: string },
  ) => void
}

function ScenarioEditorModal({
  mode,
  initial,
  onCancel,
  onSave,
}: ScenarioEditorModalProps) {
  const [action, setAction] = useState<ActionType>(
    initial?.list?.action ?? 'NAVIGATE',
  )
  const [desc, setDesc] = useState(initial?.list?.desc ?? '')
  const [meta, setMeta] = useState(initial?.list?.meta ?? '')
  const [name, setName] = useState(initial?.detail?.name ?? '')
  const [selector, setSelector] = useState(initial?.detail?.selector ?? '')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!desc.trim()) return
    onSave({ action, desc: desc.trim(), meta: meta.trim() }, {
      name: name.trim(),
      selector: selector.trim(),
    })
  }

  const isCreate = mode.kind === 'create'

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <form
        className="glass node-modal scen-editor-modal"
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal
      >
        <div className="node-modal-head">
          <div>
            <div className="node-modal-url">
              {isCreate ? '새 시나리오 추가' : `시나리오 ${mode.kind === 'edit' ? mode.id : ''} 수정`}
            </div>
            <div className="node-modal-title">
              {isCreate ? '수동으로 시나리오를 작성합니다' : '시나리오 정보 편집'}
            </div>
          </div>
          <button
            type="button"
            className="node-modal-close"
            onClick={onCancel}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="scen-editor-body">
          <label className="scen-editor-field">
            <span className="scen-editor-label">동작 타입</span>
            <select
              className="scen-editor-select"
              value={action}
              onChange={(e) => setAction(e.target.value as ActionType)}
            >
              {ACTION_OPTIONS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>

          <label className="scen-editor-field">
            <span className="scen-editor-label">시나리오 설명 *</span>
            <input
              className="scen-editor-input"
              type="text"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="예: 메인 페이지 접속 및 초기 로딩 확인"
              required
            />
          </label>

          <label className="scen-editor-field">
            <span className="scen-editor-label">메타 정보</span>
            <input
              className="scen-editor-input"
              type="text"
              value={meta}
              onChange={(e) => setMeta(e.target.value)}
              placeholder="예: GET https://example.com · timeout 10s"
            />
          </label>

          <label className="scen-editor-field">
            <span className="scen-editor-label">상세 제목</span>
            <input
              className="scen-editor-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="비워두면 설명을 그대로 사용합니다"
            />
          </label>

          <label className="scen-editor-field">
            <span className="scen-editor-label">대상 셀렉터</span>
            <input
              className="scen-editor-input"
              type="text"
              value={selector}
              onChange={(e) => setSelector(e.target.value)}
              placeholder="예: input[name=query]"
            />
          </label>
        </div>

        <div className="scen-editor-actions">
          <Button type="button" variant="ghost" onClick={onCancel}>
            취소
          </Button>
          <Button type="submit" disabled={!desc.trim()}>
            {isCreate ? '추가' : '저장'}
          </Button>
        </div>
      </form>
    </div>
  )
}
