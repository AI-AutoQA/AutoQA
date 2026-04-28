import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { authApi } from '@/api/authApi'
import { useAuthStore } from '@/store/authStore'

const USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9]*$/
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PASSWORD_ALLOWED = /^[A-Za-z0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]+$/

function passwordHasTwoKinds(pw: string) {
  const hasLetter = /[A-Za-z]/.test(pw)
  const hasDigit = /[0-9]/.test(pw)
  const hasSpecial = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(pw)
  return [hasLetter, hasDigit, hasSpecial].filter(Boolean).length >= 2
}

export default function SignupPage() {
  const navigate = useNavigate()
  const setAccessToken = useAuthStore((s) => s.setAccessToken)
  const [form, setForm] = useState({
    email: '',
    code: '',
    username: '',
    password: '',
    confirmPassword: '',
  })
  const [emailSent, setEmailSent] = useState(false)
  const [emailToken, setEmailToken] = useState<string | null>(null)
  const [usernameChecked, setUsernameChecked] = useState(false)

  const [loadingSendCode, setLoadingSendCode] = useState(false)
  const [loadingVerifyCode, setLoadingVerifyCode] = useState(false)
  const [loadingCheckUsername, setLoadingCheckUsername] = useState(false)
  const [loadingSubmit, setLoadingSubmit] = useState(false)

  const [errors, setErrors] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState('')

  const update =
    (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value
      setForm((prev) => ({ ...prev, [field]: value }))
      setErrors((prev) => ({ ...prev, [field]: '' }))
      if (field === 'email') {
        setEmailSent(false)
        setEmailToken(null)
        setNotice((prev) => ({ ...prev, email: '', code: '' }))
      }
      if (field === 'username') {
        setUsernameChecked(false)
        setNotice((prev) => ({ ...prev, username: '' }))
      }
    }

  const handleSendCode = async () => {
    if (!EMAIL_REGEX.test(form.email)) {
      setErrors((prev) => ({ ...prev, email: '올바른 이메일 형식이 아닙니다.' }))
      return
    }
    setErrors((prev) => ({ ...prev, email: '' }))
    setLoadingSendCode(true)
    try {
      await authApi.requestEmailVerification(form.email)
      setEmailSent(true)
      setEmailToken(null)
      setNotice((prev) => ({ ...prev, email: '인증코드를 발송했습니다.' }))
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        email: err instanceof Error ? err.message : '인증 요청에 실패했습니다.',
      }))
    } finally {
      setLoadingSendCode(false)
    }
  }

  const handleVerifyCode = async () => {
    if (!form.code.trim()) {
      setErrors((prev) => ({ ...prev, code: '인증코드를 입력해주세요.' }))
      return
    }
    setErrors((prev) => ({ ...prev, code: '' }))
    setLoadingVerifyCode(true)
    try {
      const data = await authApi.confirmEmailVerification(form.email, form.code)
      setEmailToken(data.token)
      setNotice((prev) => ({ ...prev, code: '이메일 인증이 완료되었습니다.' }))
    } catch (err) {
      setEmailToken(null)
      setErrors((prev) => ({
        ...prev,
        code: err instanceof Error ? err.message : '인증에 실패했습니다.',
      }))
    } finally {
      setLoadingVerifyCode(false)
    }
  }

  const handleCheckUsername = async () => {
    if (!USERNAME_REGEX.test(form.username)) {
      setErrors((prev) => ({
        ...prev,
        username: '영문 또는 영문+숫자 조합만 가능합니다.',
      }))
      return
    }
    setErrors((prev) => ({ ...prev, username: '' }))
    setLoadingCheckUsername(true)
    try {
      await authApi.checkUsername(form.username)
      setUsernameChecked(true)
      setNotice((prev) => ({ ...prev, username: '사용 가능한 아이디입니다.' }))
    } catch (err) {
      setUsernameChecked(false)
      setErrors((prev) => ({
        ...prev,
        username:
          err instanceof Error ? err.message : '아이디 확인에 실패했습니다.',
      }))
    } finally {
      setLoadingCheckUsername(false)
    }
  }

  const validateBeforeSubmit = () => {
    const next: Record<string, string> = {}
    if (!emailToken) next.code = '이메일 인증을 완료해주세요.'
    if (!usernameChecked) next.username = '아이디 중복 확인을 해주세요.'
    if (!PASSWORD_ALLOWED.test(form.password)) {
      next.password = '영문, 숫자, 특수문자만 허용됩니다.'
    } else if (!passwordHasTwoKinds(form.password)) {
      next.password = '영문/숫자/특수문자 중 2종류 이상 포함해야 합니다.'
    }
    if (form.password !== form.confirmPassword) {
      next.confirmPassword = '비밀번호가 일치하지 않습니다.'
    }
    setErrors((prev) => ({ ...prev, ...next }))
    return Object.keys(next).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitError('')
    if (!validateBeforeSubmit() || !emailToken) return
    setLoadingSubmit(true)
    try {
      const data = await authApi.signup({
        username: form.username,
        password: form.password,
        confirmPassword: form.confirmPassword,
        email: form.email,
        token: emailToken,
      })
      if (data?.accessToken) {
        setAccessToken(data.accessToken)
        navigate('/main')
      } else {
        navigate('/login')
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : '회원가입에 실패했습니다.',
      )
    } finally {
      setLoadingSubmit(false)
    }
  }

  const canSubmit =
    !!emailToken &&
    usernameChecked &&
    form.password.length > 0 &&
    form.confirmPassword.length > 0

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-bold text-white">회원가입</h2>
        <p className="text-sm text-ink-mute mt-1">새 계정을 만들어보세요</p>
      </div>

      {submitError && (
        <div className="text-sm text-status-err bg-[rgba(255,134,153,0.08)] rounded-lg px-3 py-2 shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]">
          {submitError}
        </div>
      )}

      {/* 이메일 + 인증요청 */}
      <div className="flex flex-col gap-1">
        <label className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">이메일</label>
        <div className="flex gap-2">
          <div className="flex-1">
            <Input
              type="email"
              placeholder="name@example.com"
              value={form.email}
              onChange={update('email')}
              disabled={!!emailToken}
              required
              autoComplete="email"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={handleSendCode}
            loading={loadingSendCode}
            disabled={!!emailToken}
            className="shrink-0"
          >
            {emailSent ? '재발송' : '인증요청'}
          </Button>
        </div>
        {errors.email && <p className="text-xs text-status-err">{errors.email}</p>}
        {!errors.email && notice.email && (
          <p className="text-xs text-accent">{notice.email}</p>
        )}
      </div>

      {/* 인증코드 (발송 후 표시) */}
      {emailSent && (
        <div className="flex flex-col gap-1">
          <label className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">인증코드</label>
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                type="text"
                placeholder="이메일로 받은 인증코드"
                value={form.code}
                onChange={update('code')}
                disabled={!!emailToken}
                autoComplete="one-time-code"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handleVerifyCode}
              loading={loadingVerifyCode}
              disabled={!!emailToken}
              className="shrink-0"
            >
              {emailToken ? '인증됨' : '확인'}
            </Button>
          </div>
          {errors.code && <p className="text-xs text-status-err">{errors.code}</p>}
          {!errors.code && notice.code && (
            <p className="text-xs text-status-ok">✓ {notice.code}</p>
          )}
        </div>
      )}

      {/* 아이디 + 중복확인 */}
      <div className="flex flex-col gap-1">
        <label className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">아이디</label>
        <div className="flex gap-2">
          <div className="flex-1">
            <Input
              type="text"
              placeholder="영문 또는 영문+숫자"
              value={form.username}
              onChange={update('username')}
              required
              autoComplete="username"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={handleCheckUsername}
            loading={loadingCheckUsername}
            disabled={usernameChecked}
            className="shrink-0"
          >
            {usernameChecked ? '확인됨' : '중복확인'}
          </Button>
        </div>
        {errors.username && (
          <p className="text-xs text-status-err">{errors.username}</p>
        )}
        {!errors.username && notice.username && (
          <p className="text-xs text-status-ok">✓ {notice.username}</p>
        )}
      </div>

      <Input
        label="비밀번호"
        type="password"
        placeholder="영문/숫자/특수문자 중 2종 이상"
        value={form.password}
        onChange={update('password')}
        error={errors.password}
        hint="영문, 숫자, 특수문자 중 최소 2종류 이상 포함"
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

      <Button type="submit" fullWidth loading={loadingSubmit} disabled={!canSubmit}>
        회원가입
      </Button>

      <p className="text-center text-sm text-ink-mute">
        이미 계정이 있으신가요?{' '}
        <Link to="/login" className="text-accent font-medium hover:text-white hover:underline transition-colors">
          로그인
        </Link>
      </p>
    </form>
  )
}
