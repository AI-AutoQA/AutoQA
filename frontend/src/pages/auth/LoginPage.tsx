import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { authApi } from '@/api/authApi'
import { useAuthStore } from '@/store/authStore'

export default function LoginPage() {
  const navigate = useNavigate()
  const setAccessToken = useAuthStore((s) => s.setAccessToken)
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
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">로그인</h2>
        <p className="text-sm text-slate-500 mt-1">계정에 로그인하세요</p>
      </div>

      {error && (
        <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      <Input
        label="아이디"
        type="text"
        placeholder="아이디를 입력하세요"
        value={form.username}
        onChange={(e) => setForm({ ...form, username: e.target.value })}
        required
        autoComplete="username"
      />

      <div className="flex flex-col gap-1">
        <Input
          label="비밀번호"
          type="password"
          placeholder="••••••••"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          required
          autoComplete="current-password"
        />
        <div className="flex justify-end gap-3">
          <Link
            to="/forgot-id"
            className="text-xs text-slate-500 hover:text-slate-700 hover:underline"
          >
            아이디 찾기
          </Link>
          <span className="text-xs text-slate-300">|</span>
          <Link
            to="/forgot-password"
            className="text-xs text-brand-600 hover:text-brand-700 hover:underline"
          >
            비밀번호를 잊으셨나요?
          </Link>
        </div>
      </div>

      <Button type="submit" fullWidth loading={loading}>
        로그인
      </Button>

      <p className="text-center text-sm text-slate-500">
        계정이 없으신가요?{' '}
        <Link to="/signup" className="text-brand-600 font-medium hover:underline">
          회원가입
        </Link>
      </p>
    </form>
  )
}
