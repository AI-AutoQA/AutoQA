import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'

export default function SignupPage() {
  const navigate = useNavigate()
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
  })
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const validate = () => {
    const next: Record<string, string> = {}
    if (!form.name.trim()) next.name = '이름을 입력해주세요.'
    if (!form.email.trim()) next.email = '이메일을 입력해주세요.'
    if (form.password.length < 8) next.password = '비밀번호는 8자 이상이어야 합니다.'
    if (form.password !== form.confirmPassword) next.confirmPassword = '비밀번호가 일치하지 않습니다.'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validate()) return
    setLoading(true)
    try {
      // TODO: 회원가입 API 연동
      navigate('/login')
    } finally {
      setLoading(false)
    }
  }

  const update = (field: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [field]: e.target.value }))

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">회원가입</h2>
        <p className="text-sm text-slate-500 mt-1">새 계정을 만들어보세요</p>
      </div>

      <Input
        label="이름"
        type="text"
        placeholder="홍길동"
        value={form.name}
        onChange={update('name')}
        error={errors.name}
        required
      />

      <Input
        label="이메일"
        type="email"
        placeholder="name@example.com"
        value={form.email}
        onChange={update('email')}
        error={errors.email}
        required
        autoComplete="email"
      />

      <Input
        label="비밀번호"
        type="password"
        placeholder="8자 이상 입력"
        value={form.password}
        onChange={update('password')}
        error={errors.password}
        hint="8자 이상의 비밀번호를 입력해주세요."
        required
        autoComplete="new-password"
      />

      <Input
        label="비밀번호 확인"
        type="password"
        placeholder="비밀번호 재입력"
        value={form.confirmPassword}
        onChange={update('confirmPassword')}
        error={errors.confirmPassword}
        required
        autoComplete="new-password"
      />

      <Button type="submit" fullWidth loading={loading}>
        회원가입
      </Button>

      <p className="text-center text-sm text-slate-500">
        이미 계정이 있으신가요?{' '}
        <Link to="/login" className="text-brand-600 font-medium hover:underline">
          로그인
        </Link>
      </p>
    </form>
  )
}
