import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import axios from 'axios'
import Card from '@/components/common/Card'
import ImageLightbox from '@/components/common/ImageLightbox'
import JiraConnectModal from '@/components/JiraConnectModal'
import JiraReissueModal from '@/components/JiraReissueModal'
import JiraResetModal from '@/components/JiraResetModal'
import {
  qaApi,
  type FeatureCoverage,
  type QaMetrics,
  type QaPage,
  type QaReportDetail,
  type QaScenario,
  type QaStep,
  type QaStepDetail,
} from '@/api/qaApi'
import { REPORT_ID_KEY } from '@/api/qaWs'

// ============ Helpers ============
function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatCreatedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${pad2(m)}:${pad2(s)}`
}

function urlPath(u: string): string {
  try {
    const parsed = new URL(u)
    return parsed.pathname || '/'
  } catch {
    return u || '/'
  }
}

function urlHost(u: string): string {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

function buildJiraIssueUrl(
  baseUrl: string | null | undefined,
  issueKey: string | null | undefined,
): string | null {
  const base = baseUrl?.trim().replace(/\/+$/, '')
  const key = issueKey?.trim()
  if (!base || !key) return null
  return `${base}/browse/${encodeURIComponent(key)}`
}

type ScenarioStatusKind = 'pass' | 'warn' | 'fail'
function scenarioStatus(sc: QaScenario): ScenarioStatusKind {
  if (sc.scenarioStatus === 'FAILED') return 'fail'
  if (sc.failedStepCount > 0) return 'warn'
  return 'pass'
}

function stepStatusKind(status: string): 'pass' | 'fail' | 'skipped' {
  if (status === 'FAILED' || status === 'ERROR') return 'fail'
  if (status === 'SUCCESS' || status === 'PASSED') return 'pass'
  return 'skipped'
}

function statusLabel(kind: ScenarioStatusKind): string {
  if (kind === 'pass') return '성공'
  if (kind === 'warn') return '경고'
  return '실패'
}

function stepStatusLabel(kind: 'pass' | 'fail' | 'skipped'): string {
  if (kind === 'pass') return '통과'
  if (kind === 'fail') return '실패'
  return '스킵'
}

// Jira 발급 가능한 시나리오 여부 — 명세: PASSED / SKIPPED 가 아닌 모든 상태
// DONE 은 mock/legacy 의 성공 상태이므로 동등 취급해서 제외.
function isIssuableScenario(status: string | null | undefined): boolean {
  const s = (status ?? '').toUpperCase()
  return s !== 'PASSED' && s !== 'DONE' && s !== 'SKIPPED'
}

// playwright ERROR_CODES → 한국어 라벨 + 도넛 색상.
// 백엔드가 새 코드를 추가하면 unknown으로 처리되어 fallback 색/이름이 적용된다.
const ERROR_CODE_META: Record<string, { label: string; color: string }> = {
  timeout: { label: '타임아웃', color: '#fda4af' },
  target_not_found: { label: '요소 찾기 실패', color: '#fbbf24' },
  target_not_visible: { label: '요소 보이지 않음', color: '#fb923c' },
  assertion_failed: { label: '검증 실패', color: '#c4a8ff' },
  navigation_blocked: { label: '이동 차단', color: '#93c5fd' },
  out_of_scope: { label: '범위 이탈', color: '#a78bfa' },
  auth_required: { label: '인증 필요', color: '#fcd34d' },
  context_destroyed: { label: '컨텍스트 파괴', color: '#f87171' },
  render_unstable: { label: '렌더링 불안정', color: '#fb7185' },
  modal_blocked: { label: '모달 차단', color: '#38bdf8' },
  manual_verification_required: { label: '수동 확인 필요', color: '#c084fc' },
  capture_failed: { label: '캡처 실패', color: '#94a3b8' },
  unsupported_step: { label: '미지원 스텝', color: '#a8a29e' },
  unsupported_matcher: { label: '미지원 매처', color: '#d6d3d1' },
}
const UNKNOWN_ERROR_COLOR = '#6ee7b7'

interface ErrorCategory {
  key: string
  label: string
  count: number
  color: string
}

function toErrorCategory(key: string, count: number): ErrorCategory {
  const meta = ERROR_CODE_META[key]
  return {
    key,
    label: meta?.label ?? key,
    color: meta?.color ?? UNKNOWN_ERROR_COLOR,
    count,
  }
}

function normalizeErrorCodeForDistribution(code: string): string {
  if (code === 'SIGNUP_BLOCKED') return 'assertion_failed'
  if (code === 'DEMO_FAILURE') return 'assertion_failed'
  return code
}

function aggregateErrorCategories(scenarios: ActiveScenario[]): ErrorCategory[] {
  const totals: Record<string, number> = {}
  for (const { scenario } of scenarios) {
    const ec = scenario.errorClassification
    if (!ec) continue
    for (const [code, n] of Object.entries(ec)) {
      const key = normalizeErrorCodeForDistribution(code)
      if (n > 0) totals[key] = (totals[key] ?? 0) + n
    }
  }
  return Object.entries(totals)
    .map(([key, count]) => toErrorCategory(key, count))
    .sort((a, b) => b.count - a.count)
}

function aggregateMetricErrorCategories(
  errorDistribution: QaMetrics['errorDistribution'] | undefined,
): ErrorCategory[] {
  const totals: Record<string, number> = {}
  for (const item of errorDistribution ?? []) {
    const key = normalizeErrorCodeForDistribution(
      (item.code ?? item.errorCode ?? '').trim(),
    )
    const count = Number(item.count)
    if (!key || !Number.isFinite(count) || count <= 0) continue
    totals[key] = (totals[key] ?? 0) + count
  }
  return Object.entries(totals)
    .map(([key, count]) => toErrorCategory(key, count))
    .sort((a, b) => b.count - a.count)
}

function aggregateSuiteReportErrorCategories(resultJson: unknown): ErrorCategory[] {
  const suite = resultJson as
    | {
        scenarioReports?: Array<{
          status?: string
          summary?: { errorClassification?: Record<string, unknown> }
          stepResults?: Array<{ status?: string; errorCode?: unknown }>
          errorCode?: unknown
        }>
      }
    | null
    | undefined
  const totals: Record<string, number> = {}

  for (const report of suite?.scenarioReports ?? []) {
    for (const [code, rawCount] of Object.entries(
      report.summary?.errorClassification ?? {},
    )) {
      const key = normalizeErrorCodeForDistribution(code)
      const count = Number(rawCount)
      if (Number.isFinite(count) && count > 0) {
        totals[key] = (totals[key] ?? 0) + count
      }
    }

    for (const step of report.stepResults ?? []) {
      const status = String(step.status ?? '').toLowerCase()
      const code =
        typeof step.errorCode === 'string'
          ? normalizeErrorCodeForDistribution(step.errorCode.trim())
          : ''
      if (status === 'failed' && code) {
        totals[code] = (totals[code] ?? 0) + 1
      }
    }

    const reportCode =
      typeof report.errorCode === 'string'
        ? normalizeErrorCodeForDistribution(report.errorCode.trim())
        : ''
    if (String(report.status ?? '').toLowerCase() === 'failed' && reportCode) {
      totals[reportCode] = Math.max(totals[reportCode] ?? 0, 1)
    }
  }

  return Object.entries(totals)
    .map(([key, count]) => toErrorCategory(key, count))
    .sort((a, b) => b.count - a.count)
}

// docs/playwright/qa-suite-report-schema.md + buildMetrics.js 의 태그 분류 규칙.
// 백엔드 metrics 가 비어있을 때 프론트에서 시나리오 tags 로 직접 집계.
// 스키마 예시(`["search", "critical"]`)와 AI 프롬프트(`["@smoke", "@h1"]`) 가
// 다른 prefix 형태를 보이므로 양쪽 모두 허용 — 비교 전에 @ 를 벗긴다.
const TIER_TAGS = new Set(['smoke', 'regression', 'baseline', 'critical'])
const FEATURE_TAG_LABELS: Record<string, string> = {
  'demo-placeholder': 'basic-flow',
}
const TIER_LABELS: Record<string, string> = {
  smoke: '스모크 테스트',
  regression: '회귀 테스트',
  baseline: '기준선 검증',
  critical: '크리티컬 패스',
}

function stripAt(tag: string): string {
  return tag.startsWith('@') ? tag.slice(1) : tag
}

function isTierTag(tag: string): boolean {
  return TIER_TAGS.has(stripAt(tag))
}

function isDomainTag(tag: string): boolean {
  const t = stripAt(tag)
  if (/^(food_|delivery_|platform_|service_)/.test(t)) return true
  // 언더스코어 없는 짧은 단어(yogiyo, baemin 등) 는 서비스명으로 간주.
  return /^[a-z]{3,12}$/.test(t) && !t.includes('_')
}

// 스키마상 시나리오 status: passed | partial | failed | skipped | blocked.
// 통과 판정은 buildMetrics.js 와 동일하게 passed + partial 만.
// (백엔드 QaResultPersistenceService 가 status 를 toUpperCase 로 저장하므로 대문자.)
// 'DONE' 은 legacy/mock 데이터 호환.
function isScenarioPassed(status: string): boolean {
  const s = status.toUpperCase()
  return s === 'PASSED' || s === 'PARTIAL' || s === 'DONE'
}

function aggregateCoverageFromScenarios(scenarios: ActiveScenario[]): {
  featureRows: FeatureRow[]
  tierRows: FeatureRow[]
} {
  const featureMap = new Map<string, { total: number; passed: number }>()
  const tierMap = new Map<string, { total: number; passed: number }>()

  for (const { scenario } of scenarios) {
    const passed = isScenarioPassed(scenario.scenarioStatus)
    const rawTags = scenario.tags ?? []
    const tierTags = rawTags.filter(isTierTag)
    const featureTags = rawTags.filter(
      (t) => !isTierTag(t) && !isDomainTag(t),
    )
    // 기능 태그가 하나도 없으면 'untagged' 버킷으로 — 그래야 통과율 분모에 포함됨.
    const effectiveFeatureTags = featureTags.length > 0 ? featureTags : ['untagged']

    for (const tag of effectiveFeatureTags) {
      const key = stripAt(tag)
      const entry = featureMap.get(key) ?? { total: 0, passed: 0 }
      entry.total++
      if (passed) entry.passed++
      featureMap.set(key, entry)
    }
    for (const tag of tierTags) {
      const key = stripAt(tag)
      const entry = tierMap.get(key) ?? { total: 0, passed: 0 }
      entry.total++
      if (passed) entry.passed++
      tierMap.set(key, entry)
    }
  }

  const toRow = (
    key: string,
    label: string,
    counts: { total: number; passed: number },
  ): FeatureRow => ({
    key,
    name: FEATURE_TAG_LABELS[key] ?? label,
    total: counts.total,
    failed: Math.max(0, counts.total - counts.passed),
    passRate:
      counts.total > 0 ? Math.round((counts.passed / counts.total) * 100) : 0,
  })

  const featureRows = [...featureMap.entries()]
    .map(([key, counts]) => toRow(key, key.replace(/_/g, ' '), counts))
    .sort((a, b) => b.failed - a.failed)

  const tierRows = [...tierMap.entries()]
    .map(([key, counts]) => toRow(key, TIER_LABELS[key] ?? key, counts))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))

  return { featureRows, tierRows }
}

// ============ Component ============
type RepView = 'dashboard' | 'scenarios'
type ActiveScenario = { pageId: number; scenario: QaScenario }

export default function QAResultPage() {
  const { jobId } = useParams()
  const navigate = useNavigate()
  const reportId = jobId ?? null
  const [view, setView] = useState<RepView>('dashboard')
  const [detail, setDetail] = useState<QaReportDetail | null>(null)
  const [pages, setPages] = useState<QaPage[]>([])
  const [scenariosByPage, setScenariosByPage] = useState<Record<number, QaScenario[]>>({})
  const [activeScenario, setActiveScenario] = useState<ActiveScenario | null>(null)
  const [activeSteps, setActiveSteps] = useState<QaStep[] | null>(null)
  const [stepsLoading, setStepsLoading] = useState(false)
  const [stepsError, setStepsError] = useState<string | null>(null)
  // -1 = scenario-summary view, else index into activeSteps
  const [selectedStepIdx, setSelectedStepIdx] = useState<number>(-1)
  const [stepDetail, setStepDetail] = useState<QaStepDetail | null>(null)
  const [stepDetailLoading, setStepDetailLoading] = useState(false)
  const [stepDetailError, setStepDetailError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)

  // 결과 페이지에 보고 있는 reportId 가 "현재 진행 중 (REPORT_ID_KEY)" 과 같으면
  // 그 진행 상태를 인지한 것으로 간주하고 키를 클리어. 다른 (과거) 리포트를
  // 히스토리에서 클릭해서 들어온 경우엔 현재 진행 중인 다른 QA 의 상태를
  // 건드리면 안 됨.
  useEffect(() => {
    if (typeof window === 'undefined' || !reportId) return
    try {
      const active = sessionStorage.getItem(REPORT_ID_KEY)
      if (active && active === reportId) {
        sessionStorage.removeItem(REPORT_ID_KEY)
      }
    } catch {
      // ignore
    }
  }, [reportId])

  // ---- Initial fetch ----
  useEffect(() => {
    if (!reportId) {
      navigate('/main', { replace: true })
      return
    }
    let cancelled = false
    setLoading(true)
    setFetchError(null)
    Promise.all([qaApi.getReport(reportId), qaApi.getReportPages(reportId)])
      .then(async ([d, p]) => {
        if (cancelled) return
        setDetail(d)
        const pageList = p.pages ?? []
        setPages(pageList)
        const results = await Promise.allSettled(
          pageList.map((page) => qaApi.getPageScenarios(page.pageId)),
        )
        if (cancelled) return
        const byPage: Record<number, QaScenario[]> = {}
        results.forEach((res, i) => {
          byPage[pageList[i].pageId] =
            res.status === 'fulfilled' ? res.value.scenarios ?? [] : []
        })
        setScenariosByPage(byPage)
        // Auto-pick first failed scenario, else first scenario
        const firstFail = pageList
          .flatMap((page) =>
            (byPage[page.pageId] ?? []).map((sc) => ({ pageId: page.pageId, scenario: sc })),
          )
          .find(({ scenario }) => scenario.scenarioStatus === 'FAILED')
        if (firstFail) setActiveScenario(firstFail)
        else {
          for (const page of pageList) {
            const first = byPage[page.pageId]?.[0]
            if (first) {
              setActiveScenario({ pageId: page.pageId, scenario: first })
              break
            }
          }
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        if (axios.isAxiosError(e)) {
          const status = e.response?.status
          if (status === 404 || status === 403 || status === 401) {
            navigate('/main', { replace: true })
            return
          }
        }
        setFetchError(e instanceof Error ? e.message : 'QA 리포트를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reportId, navigate])

  // ---- Fetch steps when active scenario changes ----
  useEffect(() => {
    if (!activeScenario) {
      setActiveSteps(null)
      setStepsError(null)
      setStepsLoading(false)
      setSelectedStepIdx(-1)
      return
    }
    let cancelled = false
    setStepsLoading(true)
    setStepsError(null)
    setActiveSteps(null)
    setSelectedStepIdx(-1)
    qaApi
      .getScenarioSteps(activeScenario.scenario.scenarioId)
      .then((res) => {
        if (cancelled) return
        setActiveSteps(res.steps ?? [])
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setStepsError(e instanceof Error ? e.message : 'step을 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setStepsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeScenario])

  // ---- Fetch step detail when a step is selected ----
  useEffect(() => {
    if (!activeSteps || selectedStepIdx < 0 || selectedStepIdx >= activeSteps.length) {
      setStepDetail(null)
      setStepDetailError(null)
      setStepDetailLoading(false)
      return
    }
    const step = activeSteps[selectedStepIdx]
    let cancelled = false
    setStepDetailLoading(true)
    setStepDetailError(null)
    setStepDetail(null)
    qaApi
      .getStep(step.stepId)
      .then((res) => {
        if (cancelled) return
        setStepDetail(res)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setStepDetailError(e instanceof Error ? e.message : 'step 상세를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setStepDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeSteps, selectedStepIdx])

  // ---- Derived values ----
  const summaryHost = detail ? urlHost(detail.targetUrl) : ''
  const jiraBaseUrl = detail?.jiraBaseUrl ?? null
  const allScenarios = useMemo<ActiveScenario[]>(
    () =>
      pages.flatMap((page) =>
        (scenariosByPage[page.pageId] ?? []).map((scenario) => ({
          pageId: page.pageId,
          scenario,
        })),
      ),
    [pages, scenariosByPage],
  )
  const scenarioCount = detail?.scenarioCount ?? allScenarios.length
  const successCount = detail?.successCount ?? 0
  const failedCount = detail?.failedCount ?? 0
  const warnCount = useMemo(
    () =>
      allScenarios.filter(
        ({ scenario }) =>
          scenario.scenarioStatus !== 'FAILED' && scenario.failedStepCount > 0,
      ).length,
    [allScenarios],
  )
  const totalDurationSec = (detail?.totalDuration ?? 0) / 1000

  const errorCategories = useMemo(
    () => {
      const fromScenarios = aggregateErrorCategories(allScenarios)
      if (fromScenarios.length > 0) return fromScenarios
      const fromMetrics = aggregateMetricErrorCategories(
        detail?.metrics?.errorDistribution,
      )
      if (fromMetrics.length > 0) return fromMetrics
      return aggregateSuiteReportErrorCategories(detail?.resultJson)
    },
    [allScenarios, detail?.metrics?.errorDistribution, detail?.resultJson],
  )

  // ---- Jira 발급 상태 ----
  // null 이면 모달 닫힘. 단건은 { kind:'single', scenarioId }, 일괄은 { kind:'bulk' }.
  type IssueTarget =
    | { kind: 'single'; scenarioId: number }
    | { kind: 'bulk' }
  const [issueTarget, setIssueTarget] = useState<IssueTarget | null>(null)
  // 재발급 모달 — null 이면 닫힘. 이미 발급된 시나리오 + 이전 key 를 같이 들고 옴.
  const [reissueTarget, setReissueTarget] = useState<
    { scenarioId: number; previousKey: string } | null
  >(null)
  // 보고서 단위 초기화 모달 — open 만 관리.
  const [resetModalOpen, setResetModalOpen] = useState(false)
  const [jiraIssueUrls, setJiraIssueUrls] = useState<Record<number, string>>({})

  // 발급 가능한(미발급 + 발급 가능 상태) 시나리오 ID
  const issuableIds = useMemo(
    () =>
      allScenarios
        .filter(
          ({ scenario }) =>
            !scenario.jiraIssueKey && isIssuableScenario(scenario.scenarioStatus),
        )
        .map(({ scenario }) => scenario.scenarioId),
    [allScenarios],
  )
  // 이미 발급된 Jira 키 — 보고서 초기화 모달이 사용자에게 영향 범위를 보여주는 데 사용.
  const issuedJiraKeys = useMemo(
    () =>
      allScenarios
        .map(({ scenario }) => scenario.jiraIssueKey)
        .filter((k): k is string => !!k),
    [allScenarios],
  )

  // 발급 성공 → scenariosByPage / 현재 선택 시나리오 캐시에 jiraIssueKey 반영.
  const applyJiraKeys = useCallback(
    (entries: Array<{ scenarioId: number; key: string; url?: string | null }>) => {
      if (entries.length === 0) return
      const keyMap = new Map<number, string>(
        entries.map((e) => [e.scenarioId, e.key]),
      )
      const urlEntries = entries.filter((e) => !!e.url)
      if (urlEntries.length > 0) {
        setJiraIssueUrls((prev) => {
          const next = { ...prev }
          for (const e of urlEntries) {
            if (e.url) next[e.scenarioId] = e.url
          }
          return next
        })
      }
      setScenariosByPage((prev) => {
        const next: Record<number, QaScenario[]> = {}
        for (const [pageIdStr, list] of Object.entries(prev)) {
          const pageId = Number(pageIdStr)
          next[pageId] = list.map((sc) =>
            keyMap.has(sc.scenarioId)
              ? {
                  ...sc,
                  jiraIssueKey: keyMap.get(sc.scenarioId) ?? sc.jiraIssueKey,
                }
              : sc,
          )
        }
        return next
      })
      setActiveScenario((prev) => {
        if (!prev) return prev
        const nextKey = keyMap.get(prev.scenario.scenarioId)
        if (!nextKey) return prev
        return {
          ...prev,
          scenario: {
            ...prev.scenario,
            jiraIssueKey: nextKey,
          },
        }
      })
    },
    [],
  )

  const handleSingleIssued = useCallback(
    (data: { scenarioId: number; result: { key: string; url?: string | null } }) => {
      applyJiraKeys([
        {
          scenarioId: data.scenarioId,
          key: data.result.key,
          url: data.result.url ?? null,
        },
      ])
    },
    [applyJiraKeys],
  )

  const handleBulkScenarioDone = useCallback(
    (result: { scenario_id: number; status: string; key: string | null; url?: string | null }) => {
      if (result.status !== 'SUCCESS' || !result.key) return
      applyJiraKeys([
        {
          scenarioId: result.scenario_id,
          key: result.key,
          url: result.url ?? null,
        },
      ])
    },
    [applyJiraKeys],
  )

  const handleBulkDone = useCallback(
    (status: {
      results: Array<{
        scenario_id: number
        status: string
        key: string | null
        url?: string | null
      }>
    }) => {
      const entries = status.results
        .filter((r) => r.status === 'SUCCESS' && !!r.key)
        .map((r) => ({
          scenarioId: r.scenario_id,
          key: r.key as string,
          url: r.url ?? null,
        }))
      applyJiraKeys(entries)
    },
    [applyJiraKeys],
  )

  // 재발급 — 같은 scenarioId 에 새 key 를 덮어쓴다 (applyJiraKeys 가 그대로 처리).
  const handleReissued = useCallback(
    (data: { scenarioId: number; result: { key: string; url?: string | null } }) => {
      applyJiraKeys([
        {
          scenarioId: data.scenarioId,
          key: data.result.key,
          url: data.result.url ?? null,
        },
      ])
    },
    [applyJiraKeys],
  )

  // 보고서 초기화 — 캐시의 모든 jiraIssueKey 를 null 로.
  const handleResetDone = useCallback(() => {
    setScenariosByPage((prev) => {
      const next: Record<number, QaScenario[]> = {}
      for (const [pageIdStr, list] of Object.entries(prev)) {
        const pageId = Number(pageIdStr)
        next[pageId] = list.map((sc) =>
          sc.jiraIssueKey ? { ...sc, jiraIssueKey: null } : sc,
        )
      }
      return next
    })
    setActiveScenario((prev) =>
      prev
        ? {
            ...prev,
            scenario: {
              ...prev.scenario,
              jiraIssueKey: null,
            },
          }
        : prev,
    )
    setJiraIssueUrls({})
  }, [])

  // 기능별 통과율 — playwright buildMetrics 와 동일한 태그 분류를 프론트에서도
  // 수행한다. 백엔드의 metrics.featureCoverage 가 채워져 있으면 그대로 쓰고,
  // 비어있으면 (구 리포트 / buildMetrics 미실행 케이스) 시나리오 tags 로 직접
  // 집계. 페이지 URL path 로 폴백하지 않는다 — 사용자에게 "기능" 으로 보여야
  // 의미 있고, path 는 기능이 아님.
  const { featureRows, tierRows } = useMemo<{
    featureRows: FeatureRow[]
    tierRows: FeatureRow[]
  }>(() => {
    const apiFeature = detail?.metrics?.featureCoverage
    const apiTier = detail?.metrics?.tierCoverage
    if ((apiFeature && apiFeature.length > 0) || (apiTier && apiTier.length > 0)) {
      const toRow = (c: FeatureCoverage): FeatureRow => ({
        key: c.tag,
        name:
          FEATURE_TAG_LABELS[stripAt(c.tag)] ||
          c.label ||
          c.tag.replace(/^@/, '').replace(/_/g, ' '),
        total: c.total,
        failed: Math.max(0, c.total - c.passed),
        passRate: c.passRate ?? 0,
      })
      return {
        featureRows: (apiFeature ?? []).map(toRow).sort((a, b) => b.failed - a.failed),
        tierRows: (apiTier ?? []).map(toRow),
      }
    }
    return aggregateCoverageFromScenarios(allScenarios)
  }, [detail, allScenarios])

  const isFailedReport =
    failedCount > 0 || detail?.resultJson?.overallStatus === 'FAILED'

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      {loading ? (
        <Card padding="none" className="flex items-center justify-center gap-3.5 px-12 py-16">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
          <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
            QA 리포트를 불러오는 중...
          </span>
        </Card>
      ) : fetchError ? (
        <Card padding="none" className="flex flex-col items-center gap-3.5 px-8 py-16">
          <p className="text-xl font-bold text-status-err">불러오기 실패</p>
          <p className="text-sm font-medium text-ink-mute">{fetchError}</p>
        </Card>
      ) : (
        <div className="rep-wrap">
          <TopBar
            host={summaryHost}
            detail={detail}
            view={view}
            onSwitch={setView}
            isFailedReport={isFailedReport}
            issuableIds={issuableIds}
            issuedJiraKeyCount={issuedJiraKeys.length}
            onIssueAll={() => setIssueTarget({ kind: 'bulk' })}
            onResetJira={() => setResetModalOpen(true)}
          />

          <div className={`rep-view ${view === 'dashboard' ? 'active' : ''}`}>
            <DashboardView
              scenarioCount={scenarioCount}
              successCount={successCount}
              failedCount={failedCount}
              warnCount={warnCount}
              totalDurationSec={totalDurationSec}
              featureRows={featureRows}
              tierRows={tierRows}
              errorCategories={errorCategories}
            />
          </div>

          <div className={`rep-view ${view === 'scenarios' ? 'active' : ''}`}>
            <ScenarioView
              host={summaryHost}
              jiraBaseUrl={jiraBaseUrl}
              jiraIssueUrls={jiraIssueUrls}
              pages={pages}
              allScenarios={allScenarios}
              activeScenario={activeScenario}
              onSelectScenario={(item) => setActiveScenario(item)}
              activeSteps={activeSteps}
              stepsLoading={stepsLoading}
              stepsError={stepsError}
              selectedStepIdx={selectedStepIdx}
              onSelectStep={(idx) => setSelectedStepIdx(idx)}
              stepDetail={stepDetail}
              stepDetailLoading={stepDetailLoading}
              stepDetailError={stepDetailError}
              onRequestIssueScenario={(scenarioId) =>
                setIssueTarget({ kind: 'single', scenarioId })
              }
              onRequestReissueScenario={(scenarioId, previousKey) =>
                setReissueTarget({ scenarioId, previousKey })
              }
            />
          </div>

          {issueTarget?.kind === 'single' && reportId && (
            <JiraConnectModal
              open
              mode="single"
              scenarioId={issueTarget.scenarioId}
              onClose={() => setIssueTarget(null)}
              onIssued={handleSingleIssued}
            />
          )}
          {issueTarget?.kind === 'bulk' && reportId && (
            <JiraConnectModal
              open
              mode="bulk"
              reportId={reportId}
              scenarioIds={issuableIds}
              onClose={() => setIssueTarget(null)}
              onBulkScenarioDone={handleBulkScenarioDone}
              onBulkDone={handleBulkDone}
            />
          )}
          {reissueTarget && (
            <JiraReissueModal
              open
              scenarioId={reissueTarget.scenarioId}
              previousKey={reissueTarget.previousKey}
              onClose={() => setReissueTarget(null)}
              onReissued={handleReissued}
            />
          )}
          {resetModalOpen && reportId && (
            <JiraResetModal
              open
              reportId={reportId}
              issuedKeys={issuedJiraKeys}
              onClose={() => setResetModalOpen(false)}
              onResetDone={handleResetDone}
            />
          )}
        </div>
      )}
    </div>
  )
}

// ============ Top bar ============
interface TopBarProps {
  host: string
  detail: QaReportDetail | null
  view: RepView
  onSwitch: (v: RepView) => void
  isFailedReport: boolean
  issuableIds: number[]
  issuedJiraKeyCount: number
  onIssueAll: () => void
  onResetJira: () => void
}

function TopBar({
  host,
  detail,
  view,
  onSwitch,
  isFailedReport,
  issuableIds,
  issuedJiraKeyCount,
  onIssueAll,
  onResetJira,
}: TopBarProps) {
  return (
    <div className="rep-top-bar">
      <div className="rep-top-info">
        <div className="rep-top-title">
          {host || '—'} · 자율 QA 결과
        </div>
        <div className="rep-top-meta">
          <span className={`rep-status-dot ${isFailedReport ? 'err' : ''}`} />
          {isFailedReport ? '실패' : '완료'}
          {detail ? ` · ${formatCreatedAt(detail.createdAt)}` : ''}
        </div>
      </div>

      <div className="rep-tabs">
        <button
          type="button"
          className={`rep-tab ${view === 'dashboard' ? 'active' : ''}`}
          onClick={() => onSwitch('dashboard')}
        >
          <svg viewBox="0 0 16 16" fill="currentColor">
            <rect x="1" y="1" width="6" height="6" rx="1" />
            <rect x="9" y="1" width="6" height="6" rx="1" />
            <rect x="1" y="9" width="6" height="6" rx="1" />
            <rect x="9" y="9" width="6" height="6" rx="1" />
          </svg>
          대시보드
        </button>
        <button
          type="button"
          className={`rep-tab ${view === 'scenarios' ? 'active' : ''}`}
          onClick={() => onSwitch('scenarios')}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M3 4h10M3 8h10M3 12h6" />
          </svg>
          시나리오
        </button>
      </div>

      {/* PDF 내보내기 버튼 — 백엔드 기능 연결 전까지 숨김 */}
      {/* <PdfMenu /> */}

      <JiraIssueButton count={issuableIds.length} onClick={onIssueAll} />
      {issuedJiraKeyCount > 0 && (
        <JiraResetButton count={issuedJiraKeyCount} onClick={onResetJira} />
      )}
    </div>
  )
}

interface JiraIssueButtonProps {
  count: number
  onClick: () => void
}

function JiraIssueButton({ count, onClick }: JiraIssueButtonProps) {
  const disabled = count === 0
  return (
    <div className="rep-pdf-wrap">
      <button
        type="button"
        className="rep-pdf-icon-btn"
        onClick={onClick}
        disabled={disabled}
        aria-label={`JIRA 티켓 일괄 발급${count > 0 ? ` (${count}건)` : ''}`}
        title={
          disabled
            ? '발급 가능한 시나리오가 없습니다'
            : `실패/부분/블록 시나리오 ${count}건 일괄 발급`
        }
        style={{
          width: 'auto',
          padding: '0 18px',
          gap: 8,
          fontFamily: 'var(--font-body)',
          fontSize: 16,
          fontWeight: 800,
          letterSpacing: '0.01em',
          ...(disabled ? { opacity: 0.4, cursor: 'not-allowed' } : null),
        }}
      >
        {/* Atlassian Jira mark — 3개 겹친 L 모양 */}
        <svg viewBox="0 0 32 32" fill="currentColor">
          <path d="M28.5 0H15.4c0 3.3 2.7 6 6 6h2.4v2.3c0 3.3 2.7 6 6 6V1.5c0-.8-.7-1.5-1.3-1.5z" />
          <path d="M22 6.6H8.9c0 3.3 2.7 6 6 6h2.4v2.4c0 3.3 2.7 6 6 6V8.1c0-.8-.7-1.5-1.3-1.5z" />
          <path d="M15.5 13.2H2.4c0 3.3 2.7 6 6 6h2.4v2.4c0 3.3 2.7 6 6 6V14.6c0-.8-.6-1.4-1.3-1.4z" />
        </svg>
        <span>JIRA 발급{count > 0 ? ` (${count})` : ''}</span>
      </button>
    </div>
  )
}

interface JiraResetButtonProps {
  count: number
  onClick: () => void
}

function JiraResetButton({ count, onClick }: JiraResetButtonProps) {
  return (
    <div className="rep-pdf-wrap">
      <button
        type="button"
        className="rep-pdf-icon-btn"
        onClick={onClick}
        aria-label={`JIRA 발급 초기화 (${count}건)`}
        title={`발급된 JIRA 키 ${count}건 초기화`}
        style={{
          width: 'auto',
          padding: '0 16px',
          gap: 8,
          fontFamily: 'var(--font-body)',
          fontSize: 16,
          fontWeight: 800,
          letterSpacing: '0.01em',
          background: 'rgba(255, 134, 153, 0.12)',
          boxShadow:
            'inset 0 0 0 1px rgba(255,134,153,0.45), inset 0 1px 0 rgba(255,255,255,0.24)',
        }}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 6h18" />
          <path d="M8 6V4h8v2" />
          <path d="M19 6l-1 14H6L5 6" />
          <path d="M10 11v5" />
          <path d="M14 11v5" />
        </svg>
        <span>JIRA 초기화 ({count})</span>
      </button>
    </div>
  )
}

// PDF 내보내기 메뉴 — 백엔드 기능 연결 전까지 비활성. 호출부도 같이 주석처리됨.
// 복원 시: TopBar 안의 `{/* <PdfMenu /> */}` 두 줄 주석을 풀고 아래 블록도 해제.
/*
function PdfMenu() {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="rep-pdf-wrap" ref={wrapRef}>
      <button
        type="button"
        className="rep-pdf-icon-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label="다운로드"
        aria-expanded={open}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4v12" />
          <path d="M6 12l6 6 6-6" />
          <path d="M5 20h14" />
        </svg>
      </button>
      {open && (
        <div className="rep-pdf-menu" role="menu">
          <button
            type="button"
            className="rep-pdf-menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              // TODO: wire to actual PDF export
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 4v12" />
              <path d="M6 12l6 6 6-6" />
              <path d="M5 20h14" />
            </svg>
            PDF 다운로드
          </button>
        </div>
      )}
    </div>
  )
}
*/

// ============ Dashboard view ============
interface FeatureRow {
  key: string
  name: string
  total: number
  failed: number
  passRate: number
}

interface DashboardViewProps {
  scenarioCount: number
  successCount: number
  failedCount: number
  warnCount: number
  totalDurationSec: number
  featureRows: FeatureRow[]
  tierRows: FeatureRow[]
  errorCategories: ErrorCategory[]
}

function passRateClass(rate: number): '' | 'warn' | 'danger' {
  if (rate >= 70) return ''
  if (rate >= 50) return 'warn'
  return 'danger'
}

function featurePassed(row: FeatureRow): number {
  return Math.max(0, row.total - row.failed)
}

function DashboardView({
  scenarioCount,
  successCount,
  failedCount,
  warnCount,
  totalDurationSec,
  featureRows,
  tierRows,
  errorCategories,
}: DashboardViewProps) {
  const passRate =
    scenarioCount > 0
      ? Math.round(((successCount + warnCount) / scenarioCount) * 100)
      : 0

  const errorTotal = errorCategories.reduce((s, c) => s + c.count, 0)
  const donutR = 70
  const donutCirc = 2 * Math.PI * donutR
  // pre-compute each segment's length + offset so we can draw an arbitrary number of segments
  let donutAcc = 0
  const errorSegments = errorCategories.map((c) => {
    const len = errorTotal > 0 ? (c.count / errorTotal) * donutCirc : 0
    const offset = -donutAcc
    donutAcc += len
    return { ...c, len, offset }
  })

  return (
    <div className="rep-dashboard">
      {/* Hero row */}
      <div className="rep-hero">
        <div className="rep-metric-cards">
          {/* Row 1: 전체 시나리오 / 통과율 / 총 소요 시간 */}
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot total" />
              전체 시나리오
            </div>
            <div className="rep-mc-value">{scenarioCount}</div>
          </div>
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot rate" />
              통과율
            </div>
            <div className="rep-mc-value">
              {passRate}
              <span className="rep-mc-unit">%</span>
            </div>
          </div>
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot time" />
              총 소요 시간
            </div>
            <div className="rep-mc-value">{formatDuration(totalDurationSec)}</div>
          </div>
          {/* Row 2: 통과 / 경고 / 실패 */}
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot pass" />
              통과
            </div>
            <div className="rep-mc-value">{successCount}</div>
          </div>
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot warn" />
              경고
            </div>
            <div className="rep-mc-value">{warnCount}</div>
          </div>
          <div className="glass rep-mc">
            <div className="rep-mc-label">
              <span className="rep-mc-dot fail" />
              실패
            </div>
            <div className="rep-mc-value">{failedCount}</div>
          </div>
        </div>
      </div>

      {/* Right column: feature pass rate (tag-based) + tier coverage (spans both rows) */}
      <div className="glass rep-chart-card rep-feature-chart">
          <div className="rep-chart-header">
            <div className="rep-chart-title">
              기능별 <em>통과율</em>
            </div>
            <div className="rep-chart-meta">{featureRows.length}개 기능</div>
          </div>
          <div className="rep-feature-subtitle">
            실행 계층(@smoke 등) 및 서비스 도메인 태그 제외 — 실제 기능 영역만 표시
          </div>
          <div className="rep-feature-list">
            {featureRows.length === 0 ? (
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 13,
                  color: 'rgba(200, 220, 245, 0.55)',
                  padding: '20px 0',
                  textAlign: 'center',
                }}
              >
                기능 태그 없음
              </div>
            ) : (
              featureRows.map((f) => (
                <div
                  key={f.key}
                  className="rep-feature-row"
                  title={`${f.name} · 통과 ${featurePassed(f)}/${f.total} · 실패 ${f.failed}건`}
                >
                  <div className="rep-feature-name" title={f.name}>
                    {f.name}
                  </div>
                  <div className="rep-feature-bar">
                    <div
                      className={`rep-feature-fill ${passRateClass(f.passRate)}`}
                      style={{ width: `${f.passRate}%` }}
                    />
                  </div>
                  <div className={`rep-feature-rate ${passRateClass(f.passRate)}`}>
                    {f.passRate}%
                  </div>
                  <div className="rep-feature-value">
                    {featurePassed(f)}/{f.total}
                  </div>
                </div>
              ))
            )}
            {tierRows.length > 0 && (
              <div className="rep-tier-section">
                <div className="rep-tier-header">실행 계층</div>
                {tierRows.map((f) => (
                  <div
                    key={f.key}
                    className="rep-feature-row"
                    title={`${f.name} · 통과 ${featurePassed(f)}/${f.total} · 실패 ${f.failed}건`}
                  >
                    <div className="rep-feature-name" title={f.name}>
                      {f.name}
                    </div>
                    <div className="rep-feature-bar">
                      <div
                        className={`rep-feature-fill ${passRateClass(f.passRate)}`}
                        style={{ width: `${f.passRate}%` }}
                      />
                    </div>
                    <div className={`rep-feature-rate ${passRateClass(f.passRate)}`}>
                      {f.passRate}%
                    </div>
                    <div className="rep-feature-value">
                      {featurePassed(f)}/{f.total}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

      {/* Bottom-left: error type donut */}
      <div className="glass rep-chart-card rep-error-chart">
          <div className="rep-chart-header">
            <div className="rep-chart-title violet">
              에러 유형 <em>분포</em>
            </div>
            <div className="rep-chart-meta">총 {errorTotal}건</div>
          </div>
          <div className="rep-error-donut-wrap">
            <div className="rep-error-donut">
              <svg viewBox="0 0 180 180">
                <circle
                  cx="90"
                  cy="90"
                  r={donutR}
                  fill="none"
                  stroke="rgba(180,195,255,0.05)"
                  strokeWidth="22"
                />
                {errorSegments.map((seg) => (
                  <circle
                    key={seg.key}
                    cx="90"
                    cy="90"
                    r={donutR}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="22"
                    strokeDasharray={`${seg.len} ${donutCirc}`}
                    strokeDashoffset={seg.offset}
                    transform="rotate(-90 90 90)"
                  />
                ))}
              </svg>
              <div className="rep-quality-center">
                <div className="rep-donut-total">{errorTotal}</div>
                <div className="rep-donut-sub">에러</div>
              </div>
            </div>
            <div className="rep-error-legend">
              {errorCategories.length === 0 ? (
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 13,
                    color: 'rgba(200, 220, 245, 0.55)',
                    padding: '20px 0',
                    textAlign: 'center',
                  }}
                >
                  분류된 에러가 없습니다.
                </div>
              ) : (
                errorCategories.map((cat) => {
                  const pct =
                    errorTotal > 0 ? Math.round((cat.count / errorTotal) * 100) : 0
                  return (
                    <div key={cat.key} className="rep-legend-item">
                      <span
                        className="rep-legend-color"
                        style={{ background: cat.color }}
                      />
                      <span className="rep-legend-name">{cat.label}</span>
                      <span className="rep-legend-count">{cat.count}건</span>
                      <span className="rep-legend-value">{pct}%</span>
                    </div>
                  )
                })
              )}
            </div>
          </div>
      </div>
    </div>
  )
}

// ============ Scenario view (3 panel) ============
interface ScenarioViewProps {
  host: string
  jiraBaseUrl: string | null
  jiraIssueUrls: Record<number, string>
  pages: QaPage[]
  allScenarios: ActiveScenario[]
  activeScenario: ActiveScenario | null
  onSelectScenario: (item: ActiveScenario) => void
  activeSteps: QaStep[] | null
  stepsLoading: boolean
  stepsError: string | null
  selectedStepIdx: number
  onSelectStep: (idx: number) => void
  stepDetail: QaStepDetail | null
  stepDetailLoading: boolean
  stepDetailError: string | null
  onRequestIssueScenario: (scenarioId: number) => void
  onRequestReissueScenario: (scenarioId: number, previousKey: string) => void
}

function ScenarioView({
  host,
  jiraBaseUrl,
  jiraIssueUrls,
  pages,
  allScenarios,
  activeScenario,
  onSelectScenario,
  activeSteps,
  stepsLoading,
  stepsError,
  selectedStepIdx,
  onSelectStep,
  stepDetail,
  stepDetailLoading,
  stepDetailError,
  onRequestIssueScenario,
  onRequestReissueScenario,
}: ScenarioViewProps) {
  const activeSc = activeScenario?.scenario ?? null
  const activeSt = activeSteps && selectedStepIdx >= 0 ? activeSteps[selectedStepIdx] : null
  const activePage = activeScenario
    ? pages.find((p) => p.pageId === activeScenario.pageId)
    : null
  const featureName = activePage ? urlPath(activePage.pageUrl) : '—'

  return (
    <div className="rep-scenario-layout">
      {/* Panel 1: scenario list */}
      <div className="glass rep-panel">
        <div className="rep-panel-header">
          <div className="rep-panel-title">시나리오</div>
          <div className="rep-panel-count">{allScenarios.length}</div>
        </div>
        <div className="rep-panel-body">
          {allScenarios.length === 0 ? (
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                color: 'rgba(200, 220, 245, 0.55)',
                padding: '24px 12px',
                textAlign: 'center',
              }}
            >
              시나리오가 없습니다.
            </div>
          ) : (
            allScenarios.map((item) => {
              const kind = scenarioStatus(item.scenario)
              const isActive =
                activeScenario?.scenario.scenarioId === item.scenario.scenarioId
              const page = pages.find((p) => p.pageId === item.pageId)
              return (
                <button
                  type="button"
                  key={item.scenario.scenarioId}
                  className={`rep-sce-item ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectScenario(item)}
                >
                  <div className="rep-sce-item-top">
                    <span className="rep-sce-id">
                      SC-{pad2(item.scenario.scenarioId)}
                    </span>
                    <span className={`rep-pill ${kind}`}>
                      {statusLabel(kind)}
                    </span>
                  </div>
                  <div className="rep-sce-name">{item.scenario.scenarioName}</div>
                  <div className="rep-sce-meta">
                    {page ? urlPath(page.pageUrl) : '—'} · 성공{' '}
                    {item.scenario.successStepCount} / 실패{' '}
                    {item.scenario.failedStepCount}
                  </div>
                </button>
              )
            })
          )}
        </div>
      </div>

      {/* Panel 2: steps list */}
      <div className="glass rep-panel">
        <div className="rep-panel-header">
          <div className="rep-panel-title">실행</div>
          <div className="rep-panel-count">
            {activeSteps ? activeSteps.length : '—'}
          </div>
        </div>
        <div className="rep-panel-body">
          {!activeSc ? (
            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                color: 'rgba(200, 220, 245, 0.55)',
                padding: '24px 12px',
                textAlign: 'center',
              }}
            >
              왼쪽에서 시나리오를 선택하세요.
            </div>
          ) : (
            <>
              <button
                type="button"
                className={`rep-sum-item ${selectedStepIdx === -1 ? 'active' : ''}`}
                onClick={() => onSelectStep(-1)}
              >
                <div className="rep-sum-top">
                  <div className="rep-sum-icon">
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 16 16"
                      fill="currentColor"
                    >
                      <path d="M5 3l8 5-8 5V3z" />
                    </svg>
                  </div>
                  <span className="rep-sum-label">시나리오 요약</span>
                  <span
                    className={`rep-pill ${scenarioStatus(activeSc)}`}
                    style={{ marginLeft: 'auto' }}
                  >
                    {statusLabel(scenarioStatus(activeSc))}
                  </span>
                </div>
                <div className="rep-sum-name">{activeSc.scenarioName}</div>
                <div className="rep-sum-meta">
                  SC-{pad2(activeSc.scenarioId)} · {featureName} · 성공{' '}
                  {activeSc.successStepCount} / 실패 {activeSc.failedStepCount}
                </div>
              </button>
              <div className="rep-steps-divider">
                Steps · {activeSteps ? activeSteps.length : 0}
              </div>
              {stepsLoading ? (
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    color: 'rgba(200, 220, 245, 0.55)',
                    padding: '14px 12px',
                  }}
                >
                  불러오는 중...
                </div>
              ) : stepsError ? (
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    color: '#fda4af',
                    padding: '14px 12px',
                  }}
                >
                  {stepsError}
                </div>
              ) : !activeSteps || activeSteps.length === 0 ? (
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    color: 'rgba(200, 220, 245, 0.55)',
                    padding: '14px 12px',
                  }}
                >
                  기록된 step이 없습니다.
                </div>
              ) : (
                activeSteps.map((step, i) => {
                  const kind = stepStatusKind(step.status)
                  const isActive = selectedStepIdx === i
                  return (
                    <button
                      type="button"
                      key={step.stepId}
                      className={`rep-step-item ${kind} ${isActive ? 'active' : ''}`}
                      onClick={() => onSelectStep(i)}
                    >
                      <div className="rep-step-item-top">
                        <span className="rep-step-number">{i + 1}</span>
                        <span className="rep-step-action">{step.stepType}</span>
                        <span
                          className={`rep-pill ${kind}`}
                          style={{ marginLeft: 'auto' }}
                        >
                          {stepStatusLabel(kind)}
                        </span>
                      </div>
                      <div className="rep-step-name">{step.stepName}</div>
                      <div className="rep-step-meta">
                        {step.startedAt
                          ? formatCreatedAt(step.startedAt)
                          : '—'}
                      </div>
                    </button>
                  )
                })
              )}
            </>
          )}
        </div>
      </div>

      {/* Panel 3: detail */}
      <div className="glass rep-panel rep-detail-panel">
        {!activeSc ? (
          <div className="rep-detail-empty">
            <div className="rep-detail-empty-title">시나리오를 선택하세요</div>
            <div className="rep-detail-empty-sub">
              왼쪽 목록에서 시나리오를 클릭하면
              <br />
              상세 결과를 확인할 수 있습니다.
            </div>
          </div>
        ) : activeSt ? (
          <StepDetailPanel
            host={host}
            scenarioId={activeSc.scenarioId}
            step={activeSt}
            stepIndex={selectedStepIdx}
            steps={activeSteps ?? []}
            onSelectStep={onSelectStep}
            detail={stepDetail}
            loading={stepDetailLoading}
            error={stepDetailError}
          />
        ) : (
          <ScenarioSummaryPanel
            host={host}
            featureName={featureName}
            scenario={activeSc}
            steps={activeSteps}
            jiraIssueUrl={
              jiraIssueUrls[activeSc.scenarioId] ??
              buildJiraIssueUrl(jiraBaseUrl, activeSc.jiraIssueKey)
            }
            onRequestIssue={() => onRequestIssueScenario(activeSc.scenarioId)}
            onRequestReissue={() => {
              if (activeSc.jiraIssueKey) {
                onRequestReissueScenario(activeSc.scenarioId, activeSc.jiraIssueKey)
              }
            }}
          />
        )}
      </div>
    </div>
  )
}

// ============ Detail sub-panels ============
interface ScenarioSummaryPanelProps {
  host: string
  featureName: string
  scenario: QaScenario
  steps: QaStep[] | null
  jiraIssueUrl: string | null
  onRequestIssue: () => void
  onRequestReissue: () => void
}

function ScenarioSummaryPanel({
  host,
  featureName,
  scenario,
  steps,
  jiraIssueUrl,
  onRequestIssue,
  onRequestReissue,
}: ScenarioSummaryPanelProps) {
  const kind = scenarioStatus(scenario)
  const issuable = isIssuableScenario(scenario.scenarioStatus)
  const recommendation = scenario.recommendation?.trim()
  return (
    <>
      <div className="rep-detail-header">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div className="rep-detail-breadcrumb">
            <span>SC-{pad2(scenario.scenarioId)}</span>
            <span className="sep">›</span>
            <span>시나리오 요약</span>
          </div>
          {scenario.jiraIssueKey ? (
            <div
              style={{
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              {jiraIssueUrl ? (
                <a
                  href={jiraIssueUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="JIRA 에서 보기"
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'rgba(168, 255, 217, 0.12)',
                    color: '#86efac',
                    boxShadow: 'inset 0 0 0 1px rgba(168, 255, 217, 0.3)',
                    textDecoration: 'none',
                  }}
                >
                  {scenario.jiraIssueKey} ↗
                </a>
              ) : (
                <span
                  title="JIRA 발급 완료"
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'rgba(168, 255, 217, 0.12)',
                    color: '#86efac',
                    boxShadow: 'inset 0 0 0 1px rgba(168, 255, 217, 0.3)',
                  }}
                >
                  JIRA {scenario.jiraIssueKey}
                </span>
              )}
              {issuable && (
                <button
                  type="button"
                  onClick={onRequestReissue}
                  title="같은 프로젝트 설정으로 새 JIRA 이슈를 생성"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontFamily: 'var(--font-body)',
                    fontSize: 12,
                    fontWeight: 700,
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: 'none',
                    cursor: 'pointer',
                    background: 'rgba(140, 205, 255, 0.1)',
                    color: '#fff',
                    boxShadow: 'inset 0 0 0 1px rgba(180, 220, 255, 0.35)',
                  }}
                >
                  재발급
                </button>
              )}
            </div>
          ) : issuable ? (
            <button
              type="button"
              onClick={onRequestIssue}
              style={{
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontFamily: 'var(--font-body)',
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: '0.02em',
                padding: '8px 14px',
                borderRadius: 10,
                border: 'none',
                cursor: 'pointer',
                background: 'rgba(140, 205, 255, 0.12)',
                color: '#fff',
                boxShadow:
                  'inset 0 0 0 1px rgba(180, 220, 255, 0.55), inset 0 1px 0 rgba(255,255,255,0.45)',
              }}
            >
              <svg
                viewBox="0 0 32 32"
                fill="currentColor"
                width={13}
                height={13}
                aria-hidden
              >
                <path d="M28.5 0H15.4c0 3.3 2.7 6 6 6h2.4v2.3c0 3.3 2.7 6 6 6V1.5c0-.8-.7-1.5-1.3-1.5z" />
                <path d="M22 6.6H8.9c0 3.3 2.7 6 6 6h2.4v2.4c0 3.3 2.7 6 6 6V8.1c0-.8-.7-1.5-1.3-1.5z" />
                <path d="M15.5 13.2H2.4c0 3.3 2.7 6 6 6h2.4v2.4c0 3.3 2.7 6 6 6V14.6c0-.8-.6-1.4-1.3-1.4z" />
              </svg>
              <span>JIRA 발급</span>
            </button>
          ) : null}
        </div>
        <div className="rep-detail-title">{scenario.scenarioName}</div>
        <div className="rep-detail-meta-row">
          <div>
            <span className="label">상태</span>
            <span className={`rep-pill ${kind}`}>{statusLabel(kind)}</span>
          </div>
          <div>
            <span className="label">기능</span>
            {featureName}
          </div>
          <div>
            <span className="label">시작</span>
            {scenario.startedAt ? formatCreatedAt(scenario.startedAt) : '—'}
          </div>
          {steps && (
            <div>
              <span className="label">실행</span>
              {steps.length}개
            </div>
          )}
        </div>
      </div>
      <div className="rep-detail-body">
        {scenario.scenarioSummary && (
          <div className="rep-detail-section">
            <div className="rep-recommend">
              <div className="rep-recommend-head">
                <svg
                  className="rep-recommend-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
                </svg>
                <span className="rep-recommend-label">분석 요약</span>
              </div>
              <div className="rep-recommend-text">{scenario.scenarioSummary}</div>
            </div>
          </div>
        )}

        {recommendation && (
          <div className="rep-detail-section">
            <div
              className="rep-recommend"
              style={{
                background:
                  'linear-gradient(135deg, rgba(168, 255, 217, 0.08), rgba(140, 205, 255, 0.05))',
                boxShadow:
                  'inset 0 0 0 1px rgba(168, 255, 217, 0.22), 0 0 24px rgba(168, 255, 217, 0.05)',
              }}
            >
              <div className="rep-recommend-head">
                <svg
                  className="rep-recommend-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ color: '#a8ffd9' }}
                >
                  <path d="M9 18h6" />
                  <path d="M10 22h4" />
                  <path d="M12 2a7 7 0 0 0-4 12.7V16h8v-1.3A7 7 0 0 0 12 2z" />
                </svg>
                <span className="rep-recommend-label" style={{ color: '#a8ffd9' }}>
                  AI 추천 개선안
                </span>
              </div>
              <div className="rep-recommend-text">{recommendation}</div>
            </div>
          </div>
        )}

        <div className="rep-detail-section">
          <div className="rep-detail-section-title">실행 영상</div>
          <div className="rep-video-frame">
            {scenario.scenarioVideoUrl ? (
              <video src={scenario.scenarioVideoUrl} controls />
            ) : (
              <div className="rep-video-placeholder">
                <div className="rep-play-btn">
                  <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7L8 5z" />
                  </svg>
                </div>
                <div className="rep-video-caption">녹화 영상 없음</div>
              </div>
            )}
          </div>
        </div>

        <div className="rep-detail-section">
          <div className="rep-detail-section-title">시나리오 요약</div>
          <div className="rep-info-grid">
            <div className="rep-info-cell">
              <div className="rep-info-label">통과 단계</div>
              <div className="rep-info-value mono ok">
                {scenario.successStepCount}
                {steps ? ` / ${steps.length}` : ''}
              </div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">실패 단계</div>
              <div
                className={`rep-info-value mono ${scenario.failedStepCount > 0 ? 'err' : ''}`}
              >
                {scenario.failedStepCount}
              </div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">대상 호스트</div>
              <div className="rep-info-value mono">{host || '—'}</div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">시나리오 ID</div>
              <div className="rep-info-value mono">
                SC-{pad2(scenario.scenarioId)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

interface StepDetailPanelProps {
  host: string
  scenarioId: number
  step: QaStep
  stepIndex: number
  // 라이트박스에서 좌/우로 다른 스텝 스크린샷으로 넘어가기 위해 전체 step 배열과
  // 선택 콜백을 같이 받는다. 라이트박스를 닫으면 마지막으로 이동한 스텝이
  // 선택 상태로 남아있어야 하므로, 이동 시 부모 selectedStepIdx 를 갱신한다.
  steps: QaStep[]
  onSelectStep: (idx: number) => void
  detail: QaStepDetail | null
  loading: boolean
  error: string | null
}

function StepDetailPanel({
  host,
  scenarioId,
  step,
  stepIndex,
  steps,
  onSelectStep,
  detail,
  loading,
  error,
}: StepDetailPanelProps) {
  const [zoomed, setZoomed] = useState(false)
  const kind = stepStatusKind(step.status)
  // Prefer freshly-fetched detail (full payload), fall back to the row-level step.
  const source: QaStep | QaStepDetail = detail ?? step
  const image = source.imageUrl
  const log = source.log

  // 스크린샷이 있는 스텝들의 원본 인덱스 목록. 라이트박스 좌/우 이동은
  // 이미지가 있는 스텝 사이에서만 일어난다 (없는 스텝은 보여줄 게 없음).
  const imageStepIndices = useMemo(
    () =>
      steps
        .map((s, i) => (s.imageUrl ? i : -1))
        .filter((i): i is number => i >= 0),
    [steps],
  )
  const posInImage = imageStepIndices.indexOf(stepIndex)
  const prevImageIdx =
    posInImage > 0 ? imageStepIndices[posInImage - 1] : -1
  const nextImageIdx =
    posInImage >= 0 && posInImage < imageStepIndices.length - 1
      ? imageStepIndices[posInImage + 1]
      : -1

  return (
    <>
      <div className="rep-detail-header">
        <div className="rep-detail-breadcrumb">
          <span>SC-{pad2(scenarioId)}</span>
          <span className="sep">›</span>
          <span>실행 {stepIndex + 1}</span>
          <span className="sep">›</span>
          <span>{step.stepType}</span>
        </div>
        <div className="rep-detail-title">{step.stepName}</div>
        <div className="rep-detail-meta-row">
          <div>
            <span className="label">상태</span>
            <span className={`rep-pill ${kind}`}>{stepStatusLabel(kind)}</span>
          </div>
          <div>
            <span className="label">액션</span>
            {step.stepType}
          </div>
          <div>
            <span className="label">시작</span>
            {step.startedAt ? formatCreatedAt(step.startedAt) : '—'}
          </div>
        </div>
      </div>
      <div className="rep-detail-body">
        <div className="rep-detail-section">
          <div className="rep-detail-section-title">스크린샷</div>
          <div className="rep-screenshot-frame">
            {loading ? (
              <div className="rep-screenshot-placeholder">불러오는 중...</div>
            ) : image ? (
              <img
                src={image}
                alt={step.stepName}
                className="clickable-img"
                onClick={() => setZoomed(true)}
              />
            ) : (
              <div className="rep-screenshot-placeholder">
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <circle cx="12" cy="12" r="3" />
                  <path d="M8 5l1.5-2h5L16 5" />
                </svg>
                스크린샷 없음
              </div>
            )}
          </div>
        </div>

        <div className="rep-detail-section">
          <div className="rep-detail-section-title">실행 정보</div>
          <div className="rep-info-grid">
            <div className="rep-info-cell">
              <div className="rep-info-label">스텝 ID</div>
              <div className="rep-info-value mono">{step.stepId}</div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">시나리오</div>
              <div className="rep-info-value mono">SC-{pad2(scenarioId)}</div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">타입</div>
              <div className="rep-info-value mono">{step.stepType}</div>
            </div>
            <div className="rep-info-cell">
              <div className="rep-info-label">대상 호스트</div>
              <div className="rep-info-value mono">{host || '—'}</div>
            </div>
          </div>
        </div>

        {(log || error) && (
          <div className="rep-detail-section">
            <div className="rep-detail-section-title">로그</div>
            <div
              className="rep-log-block"
              style={
                kind === 'fail'
                  ? { color: '#fda4af' }
                  : kind === 'pass'
                    ? { color: '#86efac' }
                    : undefined
              }
            >
              {error ?? log}
            </div>
          </div>
        )}
      </div>
      {zoomed && image && (
        <ImageLightbox
          src={image}
          alt={step.stepName}
          onClose={() => setZoomed(false)}
          onPrev={
            prevImageIdx >= 0
              ? () => onSelectStep(prevImageIdx)
              : undefined
          }
          onNext={
            nextImageIdx >= 0
              ? () => onSelectStep(nextImageIdx)
              : undefined
          }
          hasPrev={prevImageIdx >= 0}
          hasNext={nextImageIdx >= 0}
        />
      )}
    </>
  )
}
