import { ReactNode, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { authApi } from '@/api/authApi'

type Tab = 'id' | 'password'

/** Inline glass input — used in field-row layout next to a side button. */
const inputClass = [
  'w-full flex-1 min-w-0 rounded-2xl bg-transparent px-5 py-2.5 text-base text-white font-medium outline-none backdrop-blur-[2px]',
  'placeholder:text-[rgba(200,225,255,0.4)] placeholder:font-normal',
  'transition-[box-shadow] duration-200 shadow-input focus:shadow-input-focus',
  'disabled:opacity-60 disabled:cursor-not-allowed',
].join(' ')

interface FieldProps {
  label: string
  children: ReactNode
  error?: string
  hint?: string
}

function Field({ label, children, error, hint }: FieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">
        {label}
      </label>
      {children}
      {error && <p className="text-xs font-medium text-status-err">{error}</p>}
      {!error && hint && <p className="text-xs font-medium text-ink-mute">{hint}</p>}
    </div>
  )
}

function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl bg-[rgba(255,134,153,0.08)] px-4 py-3 text-sm text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]">
      {children}
    </div>
  )
}

function CodeSentBanner() {
  return (
    <div className="flex items-center gap-2.5 rounded-xl bg-[rgba(140,205,255,0.06)] px-4 py-3 shadow-[inset_0_0_0_1px_rgba(140,205,255,0.2)]">
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-300 opacity-70" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_10px_rgba(134,239,172,0.6)]" />
      </span>
      <span className="text-sm text-ink-soft">인증코드가 발송되었습니다</span>
    </div>
  )
}

function DoneCheck({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-4 py-2 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[rgba(168,255,217,0.12)] shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3),0_0_24px_rgba(168,255,217,0.2)]">
        <svg
          className="h-6 w-6 text-status-ok"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2.5}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      {children}
    </div>
  )
}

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
    <div className="flex flex-col">
      <h1 className="mb-3 text-center text-4xl font-extrabold tracking-tight text-white">
        계정 찾기
      </h1>

      {/* Segmented tabs */}
      <div className="mb-3 flex gap-1 rounded-xl p-1 shadow-seg">
        <button
          type="button"
          onClick={() => switchTab('id')}
          className={[
            'flex-1 rounded-lg px-4 py-2.5 text-sm font-bold transition-all',
            activeTab === 'id'
              ? 'bg-white/10 text-white shadow-seg-active'
              : 'text-ink-dim hover:text-white',
          ].join(' ')}
        >
          아이디 찾기
        </button>
        <button
          type="button"
          onClick={() => switchTab('password')}
          className={[
            'flex-1 rounded-lg px-4 py-2.5 text-sm font-bold transition-all',
            activeTab === 'password'
              ? 'bg-white/10 text-white shadow-seg-active'
              : 'text-ink-dim hover:text-white',
          ].join(' ')}
        >
          비밀번호 찾기
        </button>
      </div>

      {activeTab === 'id' ? <IdRecoveryForm /> : <PasswordRecoveryForm />}

      <div className="mt-3 text-center text-sm font-semibold">
        <Link
          to="/login"
          className="text-ink-soft transition-colors hover:text-white"
        >
          ← 로그인으로 돌아가기
        </Link>
      </div>
    </div>
  )
}

/* ============================================================
   ID RECOVERY — email → code → done(show username)
   ============================================================ */
function IdRecoveryForm() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [emailSent, setEmailSent] = useState(false)
  const [foundId, setFoundId] = useState('')
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const sendCode = async () => {
    setError('')
    setLoading(true)
    try {
      await authApi.requestIdRecoveryEmailVerification(email)
      setEmailSent(true)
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

  const verifyAndRecover = async () => {
    if (!code.trim()) {
      setError('인증코드를 입력해주세요.')
      return
    }
    setError('')
    setLoading(true)
    try {
      const { token } = await authApi.confirmIdRecoveryEmailVerification(
        email,
        code,
      )
      const { username } = await authApi.recoverUsername(email, token)
      setFoundId(username)
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '인증에 실패했습니다.')
    } finally {
      setLoading(false)
    }
  }

  if (done) {
    return (
      <DoneCheck>
        <p className="text-sm text-ink-mute">회원님의 아이디는 다음과 같습니다.</p>
        <div className="w-full rounded-xl bg-white/[0.04] px-4 py-3 text-center shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]">
          <span className="text-base font-semibold text-white">{foundId}</span>
        </div>
      </DoneCheck>
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (emailSent) verifyAndRecover()
        else sendCode()
      }}
      className="flex flex-col gap-2.5"
    >
      <p className="text-sm font-medium leading-relaxed text-ink-soft">
        가입 시 등록한 이메일로 인증코드를 발송합니다.
      </p>

      {error && <ErrorBox>{error}</ErrorBox>}

      <Input
        label="이메일"
        type="email"
        placeholder="name@example.com"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value)
          if (emailSent) setEmailSent(false)
        }}
        disabled={emailSent}
        required
        autoComplete="email"
      />

      {!emailSent && (
        <Button type="submit" fullWidth size="lg" loading={loading} className="mt-1">
          인증코드 발송
        </Button>
      )}

      {/* Code panel — slides in after sending */}
      <div
        className={[
          'overflow-hidden transition-all duration-300 ease-out',
          emailSent ? 'mt-1 max-h-[360px] opacity-100' : 'max-h-0 opacity-0',
        ].join(' ')}
      >
        <div className="flex flex-col gap-2.5">
          <CodeSentBanner />

          <Field label="인증코드" hint="3분 이내에 입력해주세요">
            <div className="flex gap-2">
              <input
                className={inputClass}
                type="text"
                placeholder="6자리 숫자"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={6}
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={sendCode}
                loading={loading}
                className="shrink-0 px-5"
              >
                재전송
              </Button>
            </div>
          </Field>

          <Button type="submit" fullWidth size="lg" loading={loading}>
            확인
          </Button>
        </div>
      </div>
    </form>
  )
}

/* ============================================================
   PASSWORD RECOVERY — email → code → reset(username) → done
   ============================================================ */
const USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9]*$/

function PasswordRecoveryForm() {
  const [step, setStep] = useState<'verify' | 'reset' | 'done'>('verify')

  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [emailSent, setEmailSent] = useState(false)
  const [token, setToken] = useState('')

  const [username, setUsername] = useState('')

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [usernameError, setUsernameError] = useState('')

  const sendCode = async () => {
    setError('')
    setLoading(true)
    try {
      await authApi.requestPasswordEmailVerification(email)
      setEmailSent(true)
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

  const verifyCode = async () => {
    if (!code.trim()) {
      setError('인증코드를 입력해주세요.')
      return
    }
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

  const submitReset = async () => {
    if (!USERNAME_REGEX.test(username)) {
      setUsernameError('영문 또는 영문+숫자 조합만 가능합니다.')
      return
    }
    setUsernameError('')
    setError('')
    setLoading(true)
    try {
      await authApi.resetPassword({ username, email, token })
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
      <DoneCheck>
        <div>
          <p className="text-base font-semibold text-white">
            임시 비밀번호를 발송했습니다
          </p>
          <p className="mt-1 text-sm text-ink-mute">
            <strong className="text-ink-soft">{email}</strong>로 발송된
            <br />
            임시 비밀번호로 로그인 후 비밀번호를 변경해주세요.
          </p>
        </div>
      </DoneCheck>
    )
  }

  if (step === 'reset') {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submitReset()
        }}
        className="flex flex-col gap-2.5"
      >
        <p className="text-sm font-medium leading-relaxed text-ink-soft">
          가입한 아이디를 입력하시면 임시 비밀번호를 이메일로 발송합니다.
        </p>

        {error && <ErrorBox>{error}</ErrorBox>}

        <Input
          label="아이디"
          type="text"
          placeholder="아이디를 입력하세요"
          value={username}
          onChange={(e) => {
            setUsername(e.target.value)
            setUsernameError('')
          }}
          error={usernameError}
          required
          autoComplete="username"
        />

        <Button type="submit" fullWidth size="lg" loading={loading}>
          임시 비밀번호 발송
        </Button>
      </form>
    )
  }

  // step === 'verify'
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (emailSent) verifyCode()
        else sendCode()
      }}
      className="flex flex-col gap-2.5"
    >
      <p className="text-sm font-medium leading-relaxed text-ink-soft">
        가입한 이메일로 인증코드를 발송합니다.
      </p>

      {error && <ErrorBox>{error}</ErrorBox>}

      <Input
        label="이메일"
        type="email"
        placeholder="name@example.com"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value)
          if (emailSent) setEmailSent(false)
        }}
        disabled={emailSent}
        required
        autoComplete="email"
      />

      {!emailSent && (
        <Button type="submit" fullWidth size="lg" loading={loading} className="mt-1">
          인증코드 발송
        </Button>
      )}

      <div
        className={[
          'overflow-hidden transition-all duration-300 ease-out',
          emailSent ? 'mt-1 max-h-[360px] opacity-100' : 'max-h-0 opacity-0',
        ].join(' ')}
      >
        <div className="flex flex-col gap-2.5">
          <CodeSentBanner />

          <Field label="인증코드" hint="3분 이내에 입력해주세요">
            <div className="flex gap-2">
              <input
                className={inputClass}
                type="text"
                placeholder="6자리 숫자"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={6}
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={sendCode}
                loading={loading}
                className="shrink-0 px-5"
              >
                재전송
              </Button>
            </div>
          </Field>

          <Button type="submit" fullWidth size="lg" loading={loading}>
            확인
          </Button>
        </div>
      </div>
    </form>
  )
}
