import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { projectApi } from '@/api/projectApi'
import { jobApi } from '@/api/jobApi'
import type { Project, TestJob } from '@/types'
import StatusBadge from '@/components/StatusBadge'

interface JobRow extends TestJob {
  baseUrl: string
}

export default function HistoryPage() {
  const [rows, setRows]       = useState<JobRow[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    async function load() {
      try {
        const projects = await projectApi.list()
        const nested = await Promise.all(
          projects.map((p: Project) =>
            jobApi
              .getByProject(p.id)
              .then((jobs) => jobs.map((j) => ({ ...j, baseUrl: p.baseUrl })))
              .catch(() => [] as JobRow[])
          )
        )
        const all = nested
          .flat()
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        setRows(all)
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [])

  return (
    <div>
      <h1 className="text-xl font-bold text-gray-900 mb-5">분석 히스토리</h1>

      {loading && (
        <p className="text-gray-400 text-sm">불러오는 중...</p>
      )}

      {!loading && rows.length === 0 && (
        <div className="text-center py-20 text-gray-400">
          <p className="text-base">분석 기록이 없습니다.</p>
          <Link to="/" className="text-sky-600 text-sm mt-2 inline-block hover:underline">
            첫 분석 시작하기 →
          </Link>
        </div>
      )}

      <div className="space-y-2">
        {rows.map((row) => (
          <Link
            key={row.id}
            to={`/jobs/${row.id}`}
            className="flex items-center justify-between bg-white border border-gray-200 rounded-xl px-4 py-3.5 hover:shadow-sm transition-shadow"
          >
            <div className="min-w-0">
              <p className="text-sm font-mono text-gray-800 truncate">{row.baseUrl}</p>
              <p className="text-xs text-gray-400 mt-0.5">
                {row.testType} · {new Date(row.createdAt).toLocaleString('ko-KR')}
              </p>
            </div>
            <div className="ml-4 shrink-0">
              <StatusBadge status={row.status} />
            </div>
          </Link>
        ))}
      </div>
    </div>
  )
}
