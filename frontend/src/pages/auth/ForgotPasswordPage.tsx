import { useState } from 'react'
import { Link } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      // TODO: 비밀번호 재설정 이메일 발송 API 연동
      setSent(true)
    } finally {
      setLoading(false)
    }
  }

  if (sent) {
    return (
      <div className="flex flex-col items-center gap-4 text-center py-2">
        <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center">
          <svg
            className="w-6 h-6 text-green-600"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <div>
          <h2 className="text-lg font-bold text-slate-900">이메일을 확인하세요</h2>
          <p className="text-sm text-slate-500 mt-1">
            <strong className="text-slate-700">{email}</strong>으로
            <br />
            비밀번호 재설정 링크를 발송했습니다.
          </p>
        </div>
        <Link
          to="/login"
          className="text-sm text-brand-600 font-medium hover:underline mt-2"
        >
          로그인으로 돌아가기
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">비밀번호 찾기</h2>
        <p className="text-sm text-slate-500 mt-1">
          가입한 이메일 주소를 입력하시면 재설정 링크를 보내드립니다.
        </p>
      </div>

      <Input
        label="이메일"
        type="email"
        placeholder="name@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
        autoComplete="email"
      />

      <Button type="submit" fullWidth loading={loading}>
        재설정 링크 발송
      </Button>

      <p className="text-center text-sm text-slate-500">
        <Link to="/login" className="text-brand-600 font-medium hover:underline">
          로그인으로 돌아가기
        </Link>
      </p>
    </form>
  )
}
