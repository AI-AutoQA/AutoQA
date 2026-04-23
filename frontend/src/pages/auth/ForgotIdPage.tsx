import { useState } from 'react'
import { Link } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'

type Step = 'email' | 'code' | 'done'

export default function ForgotIdPage() {
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [foundId, setFoundId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      // TODO: 인증코드 발송 API 연동
      setStep('code')
    } catch {
      setError('인증코드 발송에 실패했습니다. 다시 시도해주세요.')
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      // TODO: 인증코드 검증 및 아이디 조회 API 연동
      setFoundId('user_id_example')
      setStep('done')
    } catch {
      setError('인증코드가 올바르지 않습니다.')
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    setError('')
    setLoading(true)
    try {
      // TODO: 인증코드 재발송 API 연동
    } finally {
      setLoading(false)
    }
  }

  if (step === 'done') {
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
          <h2 className="text-lg font-bold text-slate-900">아이디를 찾았습니다</h2>
          <p className="text-sm text-slate-500 mt-1">회원님의 아이디는 다음과 같습니다.</p>
        </div>
        <div className="w-full rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center">
          <span className="text-base font-semibold text-slate-900">{foundId}</span>
        </div>
        <div className="flex flex-col gap-2 w-full mt-2">
          <Link
            to="/login"
            className="text-sm text-brand-600 font-medium hover:underline"
          >
            로그인으로 돌아가기
          </Link>
          <Link
            to="/forgot-password"
            className="text-sm text-slate-500 hover:underline"
          >
            비밀번호 찾기
          </Link>
        </div>
      </div>
    )
  }

  if (step === 'code') {
    return (
      <form onSubmit={handleVerifyCode} className="flex flex-col gap-5">
        <div>
          <h2 className="text-xl font-bold text-slate-900">인증코드 입력</h2>
          <p className="text-sm text-slate-500 mt-1">
            <strong className="text-slate-700">{email}</strong>으로
            <br />
            발송된 인증코드를 입력해주세요.
          </p>
        </div>

        {error && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <Input
          label="인증코드"
          type="text"
          placeholder="6자리 인증코드"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
          autoComplete="one-time-code"
          inputMode="numeric"
        />

        <Button type="submit" fullWidth loading={loading}>
          확인
        </Button>

        <div className="flex items-center justify-between text-sm">
          <button
            type="button"
            onClick={() => {
              setStep('email')
              setCode('')
              setError('')
            }}
            className="text-slate-500 hover:underline"
          >
            이메일 다시 입력
          </button>
          <button
            type="button"
            onClick={handleResend}
            disabled={loading}
            className="text-brand-600 font-medium hover:underline disabled:opacity-50"
          >
            인증코드 재발송
          </button>
        </div>
      </form>
    )
  }

  return (
    <form onSubmit={handleSendCode} className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">아이디 찾기</h2>
        <p className="text-sm text-slate-500 mt-1">
          가입 시 등록한 이메일로 인증코드를 발송합니다.
        </p>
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
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
        autoComplete="email"
      />

      <Button type="submit" fullWidth loading={loading}>
        인증코드 발송
      </Button>

      <p className="text-center text-sm text-slate-500">
        <Link to="/login" className="text-brand-600 font-medium hover:underline">
          로그인으로 돌아가기
        </Link>
      </p>
    </form>
  )
}
