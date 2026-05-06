import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import Badge from '@/components/common/Badge'
import { qaApi, type QaReport } from '@/api/qaApi'
import { REPORT_ID_KEY } from '@/api/qaWs'

type FilterKey = 'all' | 'ok' | 'warn' | 'err' | 'run'

type StatusMeta = {
  key: FilterKey
  label: string
  variant: 'success' | 'warning' | 'error' | 'running'
}

const STATUSES: Record<Exclude<FilterKey, 'all'>, StatusMeta> = {
  ok: { key: 'ok', label: '성공', variant: 'success' },
  warn: { key: 'warn', label: '경고', variant: 'warning' },
  err: { key: 'err', label: '실패', variant: 'error' },
  run: { key: 'run', label: '실행 중', variant: 'running' },
}

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'ok', label: '성공' },
  { key: 'warn', label: '경고' },
  { key: 'err', label: '실패' },
  { key: 'run', label: '실행 중' },
]

interface HistoryEntry {
  id: string
  date: string
  url: string
  duration: string
  status: StatusMeta
  issues: number | null
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatCreatedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${pad2(m)}:${pad2(s)}`
}

function reportToEntry(r: QaReport): HistoryEntry {
  const status: StatusMeta = r.fail_count > 0 ? STATUSES.err : STATUSES.ok
  return {
    id: r.report_id,
    date: formatCreatedAt(r.created_at),
    url: r.page_url,
    duration: formatDuration(r.duration),
    status,
    issues: r.fail_count,
  }
}

const issueClass = (status: StatusMeta) => {
  if (status.key === 'err') return 'text-status-err'
  if (status.key === 'warn') return 'text-amber-300'
  if (status.key === 'ok') return 'text-status-ok'
  return 'text-ink-soft'
}

const URL_PATTERN = /^https?:\/\/.+/i

export default function MainPage() {
  const navigate = useNavigate()
  const [url, setUrl] = useState('https://www.naver.com')
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    qaApi
      .getReports()
      .then((reports) => {
        if (cancelled) return
        setEntries(reports.map(reportToEntry))
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'QA 기록을 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter((e) => {
      const matchFilter = activeFilter === 'all' || e.status.key === activeFilter
      const matchSearch =
        !q || e.url.toLowerCase().includes(q) || e.date.toLowerCase().includes(q)
      return matchFilter && matchSearch
    })
  }, [entries, search, activeFilter])

  const counterText =
    search.trim() || activeFilter !== 'all'
      ? `검색 결과 ${filtered.length}건`
      : `표시됨 ${entries.length}건`

  const onStartAnalyze = async () => {
    const trimmed = url.trim()
    if (!trimmed || starting) return
    if (!URL_PATTERN.test(trimmed)) {
      setStartError('http:// 또는 https:// 로 시작하는 URL을 입력해주세요.')
      return
    }
    setStarting(true)
    setStartError(null)
    try {
      const res = await qaApi.start({ page_url: trimmed })
      localStorage.setItem(REPORT_ID_KEY, res.report_id)
      navigate('/analysis', {
        state: { url: trimmed, reportId: res.report_id },
      })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'QA 분석을 시작하지 못했습니다.'
      setStartError(msg)
    } finally {
      setStarting(false)
    }
  }

  const onCardClick = (e: HistoryEntry) => {
    if (e.status.key === 'run') navigate('/qa/scenario')
    else navigate(`/qa/result/${e.id}`)
  }

  return (
    <div className="page-container max-w-[1620px] !pt-4 !pb-8">
      {/* HERO — URL 입력 + 분석 시작 */}
      <Card padding="none" className="mb-5 px-12 py-12 max-md:px-6 max-md:py-8">
        <h1 className="mb-4 text-4xl font-bold leading-snug tracking-[-0.02em] text-white max-md:text-2xl">
          URL을 지정하면 <span className="text-accent">AutoQA</span>가 나머지를 맡습니다
        </h1>
        <p className="mb-8 text-lg font-medium leading-relaxed tracking-[0.01em] text-ink-soft max-md:text-base">
          대상 주소를 입력하세요. 자율 시나리오가 생성되고, QA가 실행되며, 보고서가 반환됩니다.
        </p>

        <div
          className={[
            'flex items-stretch gap-2 rounded-2xl p-1.5 backdrop-blur-glass',
            'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_2px_1px_-1px_rgba(255,255,255,0.55),inset_16px_0_30px_-16px_rgba(255,255,255,0.22),inset_-16px_0_30px_-16px_rgba(255,255,255,0.22),inset_0_-2px_1px_-1px_rgba(180,220,255,0.3)]',
          ].join(' ')}
        >
          <div className="flex items-center gap-2 px-5 text-lg font-semibold tracking-[0.08em] text-accent max-md:text-base">
            <span aria-hidden>▸</span>
            <span>대상</span>
          </div>
          <input
            type="text"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              if (startError) setStartError(null)
            }}
            placeholder="https://your-service.com"
            className="flex-1 bg-transparent px-3 py-4 text-xl font-medium tracking-[0.01em] text-white outline-none placeholder:font-normal placeholder:text-[rgba(200,225,255,0.4)] max-md:text-base"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && url.trim()) onStartAnalyze()
            }}
            disabled={starting}
          />
          <Button
            variant="primary"
            onClick={onStartAnalyze}
            disabled={!url.trim() || starting}
            className="!px-8"
          >
            {starting ? '시작 중...' : '분석 시작'}
          </Button>
        </div>
        {startError && (
          <p className="mt-3 text-sm font-medium text-status-err">{startError}</p>
        )}
      </Card>

      {/* HISTORY SECTION */}
      <section className="mt-2">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-6">
          <div className="flex flex-col gap-1">
            <h2 className="text-2xl font-extrabold tracking-[-0.01em] text-white max-md:text-xl">
              QA 진행 내역
            </h2>
            <span className="font-mono text-sm font-semibold tracking-[0.06em] text-ink-soft">
              {counterText}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3.5">
            {/* 검색 */}
            <div
              className={[
                'relative flex w-80 max-w-full items-center rounded-2xl backdrop-blur-glass transition-shadow duration-200',
                'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_2px_1px_-1px_rgba(255,255,255,0.55),inset_12px_0_24px_-12px_rgba(255,255,255,0.2),inset_-12px_0_24px_-12px_rgba(255,255,255,0.2),inset_0_-2px_1px_-1px_rgba(180,220,255,0.3)]',
                'focus-within:shadow-[inset_0_0_0_1px_rgba(180,220,255,0.5),inset_0_2px_1px_-1px_rgba(255,255,255,0.85),inset_14px_0_28px_-14px_rgba(180,220,255,0.35),inset_-14px_0_28px_-14px_rgba(180,220,255,0.35),inset_0_-2px_1px_-1px_rgba(200,230,255,0.5),0_0_28px_rgba(140,205,255,0.18)]',
              ].join(' ')}
            >
              <svg
                className="ml-4 h-4 w-4 shrink-0 text-ink-mute"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden
              >
                <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
                <line
                  x1="16.5"
                  y1="16.5"
                  x2="21"
                  y2="21"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="URL 또는 날짜로 검색"
                className="flex-1 bg-transparent px-2 py-3 text-sm font-medium tracking-[0.01em] text-white outline-none placeholder:font-normal placeholder:text-[rgba(200,225,255,0.4)]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="검색어 지우기"
                  className="px-3.5 py-1.5 text-sm font-semibold text-ink-mute transition-[color,transform] duration-200 hover:scale-110 hover:text-white"
                >
                  ✕
                </button>
              )}
            </div>

            {/* 필터 칩 */}
            <div
              className={[
                'flex gap-1.5 rounded-xl p-1 backdrop-blur-glass shadow-seg',
              ].join(' ')}
            >
              {FILTERS.map((f) => {
                const active = activeFilter === f.key
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setActiveFilter(f.key)}
                    className={[
                      'rounded-lg px-4 py-2 text-sm font-semibold tracking-[0.01em] transition-colors duration-200',
                      active
                        ? 'bg-white/10 text-white shadow-seg-active'
                        : 'bg-transparent text-ink-dim hover:text-white',
                    ].join(' ')}
                  >
                    {f.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* CARD GRID */}
        {loading ? (
          <div className="flex items-center justify-center gap-3.5 py-16 font-mono text-sm font-medium tracking-wider text-ink-mute">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
            <span>불러오는 중...</span>
          </div>
        ) : error ? (
          <div className="mt-6 flex flex-col items-center gap-3.5 px-8 py-16">
            <p className="text-xl font-bold text-status-err">불러오기 실패</p>
            <p className="text-sm font-medium text-ink-mute">{error}</p>
          </div>
        ) : filtered.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((e) => (
              <Card
                key={e.id}
                padding="none"
                className="cursor-pointer px-7 py-6 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-glass-hover"
                onClick={() => onCardClick(e)}
              >
                <div className="mb-3.5 flex items-center justify-between">
                  <span className="font-mono text-sm font-semibold tracking-wide text-ink-dim">
                    {e.date}
                  </span>
                  <Badge variant={e.status.variant} size="sm">
                    {e.status.label}
                  </Badge>
                </div>
                <div
                  title={e.url}
                  className="mb-4 truncate font-mono text-base font-semibold text-white"
                >
                  {e.url}
                </div>
                <div className="flex items-center justify-between gap-3.5">
                  <div className="flex gap-5 font-mono text-sm font-medium text-ink-soft">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-mute">
                        소요
                      </span>
                      <span className="text-base font-bold text-white">{e.duration}</span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <span className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-mute">
                        이슈
                      </span>
                      <span className={['text-base font-bold', issueClass(e.status)].join(' ')}>
                        {e.issues === null ? '—' : e.issues}
                      </span>
                    </div>
                  </div>
                  <span
                    className="text-xl text-ink-mute transition-[transform,color] duration-200 group-hover:translate-x-1 group-hover:text-white"
                    aria-hidden
                  >
                    ›
                  </span>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <div className="mt-6 flex flex-col items-center gap-3.5 px-8 py-16">
            <svg
              className="h-16 w-16 text-[rgba(200,225,255,0.4)]"
              viewBox="0 0 48 48"
              fill="none"
              aria-hidden
            >
              <circle cx="22" cy="22" r="14" stroke="currentColor" strokeWidth="2.5" opacity="0.5" />
              <line
                x1="32"
                y1="32"
                x2="42"
                y2="42"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity="0.5"
              />
            </svg>
            <p className="text-xl font-bold text-ink-soft">
              {entries.length === 0 ? 'QA 기록이 없습니다' : '검색 결과 없음'}
            </p>
            <p className="text-sm font-medium text-ink-mute">
              {entries.length === 0
                ? '위에서 URL을 입력하고 분석을 시작해보세요'
                : '다른 키워드를 시도하거나 필터를 변경해보세요'}
            </p>
          </div>
        )}
      </section>
    </div>
  )
}
