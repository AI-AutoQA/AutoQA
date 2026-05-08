import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { authApi } from '@/api/authApi'
import { useAuthStore } from '@/store/authStore'

export default function LoginPage() {
  const navigate = useNavigate()
  const setAccessToken = useAuthStore((s) => s.setAccessToken)
  const setUsername = useAuthStore((s) => s.setUsername)
  const [form, setForm] = useState({ username: '', password: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const data = await authApi.login(form.username, form.password)
      setAccessToken(data.accessToken)
      setUsername(form.username)
      navigate('/main')
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '아이디 또는 비밀번호가 올바르지 않습니다.',
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col">
      <h1 className="mb-3 text-center text-4xl font-extrabold tracking-tight text-white">
        로그인
      </h1>

      {error && (
        <div className="mb-3 rounded-xl bg-[rgba(255,134,153,0.08)] px-4 py-3 text-sm text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]">
          {error}
        </div>
      )}

      <div className="flex flex-col gap-2.5">
        <Input
          label="아이디"
          type="text"
          placeholder="tony_stark"
          value={form.username}
          onChange={(e) => setForm({ ...form, username: e.target.value })}
          required
          autoComplete="username"
        />
        <Input
          label="비밀번호"
          type="password"
          placeholder="••••••••"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          required
          autoComplete="current-password"
        />
      </div>

      <div className="mt-3">
        <Button type="submit" fullWidth size="lg" loading={loading}>
          로그인
        </Button>
      </div>

      <div className="mt-2.5 flex justify-between text-sm font-semibold">
        <Link
          to="/forgot-id"
          className="text-ink-soft transition-colors hover:text-white"
        >
          ID · PW 찾기
        </Link>
        <Link
          to="/signup"
          className="text-ink-soft transition-colors hover:text-white"
        >
          회원가입 →
        </Link>
      </div>
    </form>
  )
}
