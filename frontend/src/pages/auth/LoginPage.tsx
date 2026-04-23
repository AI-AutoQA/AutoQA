import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'

export default function LoginPage() {
  const navigate = useNavigate()
  const [form, setForm] = useState({ email: '', password: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      // TODO: 로그인 API 연동
      navigate('/main')
    } catch {
      setError('이메일 또는 비밀번호가 올바르지 않습니다.')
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
        label="이메일"
        type="email"
        placeholder="name@example.com"
        value={form.email}
        onChange={(e) => setForm({ ...form, email: e.target.value })}
        required
        autoComplete="email"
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
