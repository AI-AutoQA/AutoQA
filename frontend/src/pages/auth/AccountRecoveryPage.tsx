import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { authApi } from '@/api/authApi'

type Tab = 'id' | 'password'

export default function AccountRecoveryPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const activeTab: Tab = location.pathname.includes('forgot-password')
    ? 'password'
    : 'id'

  const switchTab = (tab: Tab) => {
    navigate(tab === 'id' ? '/forgot-id' : '/forgot-password', { replace: true })
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-slate-900">계정 찾기</h2>
        <p className="text-sm text-slate-500 mt-1">
          아이디 또는 비밀번호를 찾아보세요
        </p>
      </div>

      <div className="flex gap-1 p-1 bg-slate-100 rounded-lg">
        <button
          type="button"
          onClick={() => switchTab('id')}
          className={[
            'flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors',
            activeTab === 'id'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900',
          ].join(' ')}
        >
          아이디 찾기
        </button>
        <button
          type="button"
          onClick={() => switchTab('password')}
          className={[
            'flex-1 py-2 px-4 rounded-md text-sm font-medium transition-colors',
            activeTab === 'password'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900',
          ].join(' ')}
        >
          비밀번호 찾기
        </button>
      </div>

      {activeTab === 'id' ? <IdRecoveryForm /> : <PasswordRecoveryForm />}

      <p className="text-center text-sm text-slate-500">
        <Link to="/login" className="text-brand-600 font-medium hover:underline">
          로그인으로 돌아가기
        </Link>
      </p>
    </div>
  )
}

type IdStep = 'email' | 'code' | 'done'

function IdRecoveryForm() {
  const [step, setStep] = useState<IdStep>('email')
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
      await authApi.requestIdRecoveryEmailVerification(email)
      setStep('code')
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '인증코드 발송에 실패했습니다. 다시 시도해주세요.',
      )
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const { token } = await authApi.confirmIdRecoveryEmailVerification(
        email,
        code,
      )
      const { username } = await authApi.recoverUsername(email, token)
      setFoundId(username)
      setStep('done')
    } catch (err) {
      setError(err instanceof Error ? err.message : '인증에 실패했습니다.')
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    setError('')
    setLoading(true)
    try {
      await authApi.requestIdRecoveryEmailVerification(email)
    } catch (err) {
      setError(
        err instanceof Error ? err.message : '재발송에 실패했습니다.',
      )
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
          <p className="text-sm text-slate-500">회원님의 아이디는 다음과 같습니다.</p>
        </div>
        <div className="w-full rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center">
          <span className="text-base font-semibold text-slate-900">{foundId}</span>
        </div>
      </div>
    )
  }

  if (step === 'code') {
    return (
      <form onSubmit={handleVerifyCode} className="flex flex-col gap-5">
        <p className="text-sm text-slate-500">
          <strong className="text-slate-700">{email}</strong>으로
          <br />
          발송된 인증코드를 입력해주세요.
        </p>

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
      <p className="text-sm text-slate-500">
        가입 시 등록한 이메일로 인증코드를 발송합니다.
      </p>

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
    </form>
  )
}

type PasswordStep = 'email' | 'code' | 'reset' | 'done'

const USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9]*$/

function PasswordRecoveryForm() {
  const [step, setStep] = useState<PasswordStep>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [token, setToken] = useState('')
  const [username, setUsername] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      await authApi.requestPasswordEmailVerification(email)
      setStep('code')
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '인증코드 발송에 실패했습니다. 다시 시도해주세요.',
      )
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const data = await authApi.confirmPasswordEmailVerification(email, code)
      setToken(data.token)
      setStep('reset')
    } catch (err) {
      setError(err instanceof Error ? err.message : '인증에 실패했습니다.')
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    setError('')
    setLoading(true)
    try {
      await authApi.requestPasswordEmailVerification(email)
    } catch (err) {
      setError(
        err instanceof Error ? err.message : '재발송에 실패했습니다.',
      )
    } finally {
      setLoading(false)
    }
  }

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault()
    const next: Record<string, string> = {}
    if (!USERNAME_REGEX.test(username)) {
      next.username = '영문 또는 영문+숫자 조합만 가능합니다.'
    }
    setFieldErrors(next)
    if (Object.keys(next).length > 0) return

    setError('')
    setLoading(true)
    try {
      await authApi.resetPassword({
        username,
        email,
        token,
      })
      setStep('done')
    } catch (err) {
      setError(
        err instanceof Error ? err.message : '비밀번호 재설정에 실패했습니다.',
      )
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
          <p className="text-base font-semibold text-slate-900">
            임시 비밀번호를 발송했습니다
          </p>
          <p className="text-sm text-slate-500 mt-1">
            <strong className="text-slate-700">{email}</strong>로 발송된
            <br />
            임시 비밀번호로 로그인 후 비밀번호를 변경해주세요.
          </p>
        </div>
      </div>
    )
  }

  if (step === 'reset') {
    return (
      <form onSubmit={handleReset} className="flex flex-col gap-5">
        <p className="text-sm text-slate-500">
          가입한 아이디를 입력하시면 임시 비밀번호를 이메일로 발송합니다.
        </p>

        {error && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <Input
          label="아이디"
          type="text"
          placeholder="아이디를 입력하세요"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value)
            setFieldErrors((p) => ({ ...p, username: '' }))
          }}
          error={fieldErrors.username}
          required
          autoComplete="username"
        />

        <Button type="submit" fullWidth loading={loading}>
          임시 비밀번호 발송
        </Button>
      </form>
    )
  }

  if (step === 'code') {
    return (
      <form onSubmit={handleVerifyCode} className="flex flex-col gap-5">
        <p className="text-sm text-slate-500">
          <strong className="text-slate-700">{email}</strong>으로
          <br />
          발송된 인증코드를 입력해주세요.
        </p>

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
      <p className="text-sm text-slate-500">
        가입한 이메일로 인증코드를 발송합니다.
      </p>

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
    </form>
  )
}
