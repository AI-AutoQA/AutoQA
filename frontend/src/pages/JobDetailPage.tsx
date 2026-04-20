import { useEffect, useRef, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { jobApi } from '@/api/jobApi'
import { projectApi } from '@/api/projectApi'
import type { TestJob, TestResult, Project } from '@/types'
import StatusBadge from '@/components/StatusBadge'
import PhaseIndicator from '@/components/PhaseIndicator'
import LogPanel from '@/components/LogPanel'
import ResultPanel from '@/components/ResultPanel'

const ACTIVE = new Set<string>(['PENDING', 'RUNNING'])
const POLL_MS = 3000

export default function JobDetailPage() {
  const { id } = useParams<{ id: string }>()
  const jobId = Number(id)

  // 로컬 상태 — 공유 불필요한 UI 데이터
  const [job, setJob]         = useState<TestJob | null>(null)
  const [project, setProject] = useState<Project | null>(null)
  const [result, setResult]   = useState<TestResult | null>(null)
  const [error, setError]     = useState<string | null>(null)

  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    let cancelled = false

    async function init() {
      try {
        const j = await jobApi.getById(jobId)
        if (cancelled) return
        setJob(j)

        // 프로젝트 정보 병렬 로드
        projectApi.getById(j.projectId).then((p) => {
          if (!cancelled) setProject(p)
        })

        // 완료 상태면 결과 바로 조회
        if (!ACTIVE.has(j.status)) {
          if (j.status === 'PASSED' || j.status === 'FAILED') {
            const r = await jobApi.getResult(jobId).catch(() => null)
            if (!cancelled && r) setResult(r)
          }
          return
        }

        // 진행 중 — 폴링 시작
        pollingRef.current = setInterval(async () => {
          if (cancelled) return
          try {
            const updated = await jobApi.getById(jobId)
            if (cancelled) return
            setJob(updated)

            if (!ACTIVE.has(updated.status)) {
              clearInterval(pollingRef.current!)
              pollingRef.current = null

              if (updated.status === 'PASSED' || updated.status === 'FAILED') {
                const r = await jobApi.getResult(jobId).catch(() => null)
                if (!cancelled && r) setResult(r)
              }
            }
          } catch {
            // 폴링 실패는 무시 (다음 주기에 재시도)
          }
        }, POLL_MS)
      } catch (err) {
        if (!cancelled) setError((err as Error).message)
      }
    }

    init()

    return () => {
      cancelled = true
      if (pollingRef.current) {
        clearInterval(pollingRef.current)
        pollingRef.current = null
      }
    }
  }, [jobId])

  const isActive = job ? ACTIVE.has(job.status) : false

  if (error) {
    return (
      <div className="text-center py-20">
        <p className="text-red-500 text-sm">{error}</p>
        <Link to="/" className="text-sky-600 text-sm mt-3 inline-block hover:underline">
          ← 분석 시작으로 돌아가기
        </Link>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <Link to="/" className="text-sm text-sky-600 hover:underline inline-block">
        ← 새 분석 시작
      </Link>

      {/* 잡 정보 카드 */}
      {job && (
        <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
          {/* 타이틀 + 뱃지 */}
          <div className="flex items-center justify-between mb-5">
            <h1 className="text-base font-semibold text-gray-900">
              분석 #{job.id}
            </h1>
            <StatusBadge status={job.status} />
          </div>

          {/* 단계 표시 */}
          <div className="flex justify-center mb-5">
            <PhaseIndicator status={job.status} />
          </div>

          {/* 메타 정보 */}
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm border-t border-gray-100 pt-4">
            <dt className="text-gray-500 whitespace-nowrap">분석 대상 URL</dt>
            <dd className="font-mono text-xs truncate">
              {project ? (
                <a
                  href={project.baseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-600 hover:underline"
                >
                  {project.baseUrl}
                </a>
              ) : (
                <span className="text-gray-400">불러오는 중...</span>
              )}
            </dd>

            <dt className="text-gray-500">테스트 유형</dt>
            <dd className="text-gray-900">{job.testType}</dd>

            {job.scenarioPrompt && (
              <>
                <dt className="text-gray-500">시나리오</dt>
                <dd className="text-gray-900 line-clamp-2">{job.scenarioPrompt}</dd>
              </>
            )}

            <dt className="text-gray-500">시작 시각</dt>
            <dd className="text-gray-900">
              {new Date(job.createdAt).toLocaleString('ko-KR')}
            </dd>
          </dl>
        </div>
      )}

      {/* 실시간 로그 패널 */}
      {job && <LogPanel jobId={jobId} active={isActive} />}

      {/* 결과 패널 */}
      {result && job && <ResultPanel result={result} reportPath={job.reportPath} />}

      {/* 완료됐지만 결과 없는 경우 (ERROR 등) */}
      {!result && job && !isActive && job.status === 'ERROR' && (
        <div className="bg-red-50 border border-red-100 rounded-xl px-5 py-4 text-sm text-red-600">
          테스트 실행 중 오류가 발생했습니다.
        </div>
      )}

      {/* 스켈레톤 (초기 로딩) */}
      {!job && !error && (
        <div className="bg-white border border-gray-200 rounded-xl p-5 animate-pulse">
          <div className="h-4 bg-gray-200 rounded w-1/3 mb-4" />
          <div className="h-3 bg-gray-100 rounded w-2/3" />
        </div>
      )}
    </div>
  )
}
