import { ReactNode, useState } from 'react'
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
}

function Field({ label, children, error }: FieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">
        {label}
      </label>
      {children}
      {error && <p className="text-xs font-medium text-status-err">{error}</p>}
    </div>
  )
}

export default function SignupPage() {
  const navigate = useNavigate()
  const setAccessToken = useAuthStore((s) => s.setAccessToken)
  const setUsername = useAuthStore((s) => s.setUsername)
  const [form, setForm] = useState({
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
  })

  const [loadingSubmit, setLoadingSubmit] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState('')

  const update =
    (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value
      setForm((prev) => ({ ...prev, [field]: value }))
      setErrors((prev) => ({ ...prev, [field]: '' }))
      setSubmitError('')
    }

  const validateBeforeSubmit = () => {
    const next: Record<string, string> = {}
    const email = form.email.trim()
    const username = form.username.trim()

    if (!EMAIL_REGEX.test(email)) {
      next.email = '올바른 이메일 형식이 아닙니다.'
    }
    if (!USERNAME_REGEX.test(username)) {
      next.username = '영문 또는 영문+숫자 조합만 가능합니다.'
    }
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
    if (!validateBeforeSubmit()) return

    setLoadingSubmit(true)
    try {
      const username = form.username.trim()
      const data = await authApi.signup({
        username,
        password: form.password,
        confirmPassword: form.confirmPassword,
        email: form.email.trim(),
      })
      if (data?.accessToken) {
        setAccessToken(data.accessToken)
        setUsername(username)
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
    form.email.trim().length > 0 &&
    form.username.trim().length > 0 &&
    form.password.length > 0 &&
    form.confirmPassword.length > 0

  return (
    <form onSubmit={handleSubmit} className="flex flex-col">
      <h1 className="mb-3 text-center text-4xl font-extrabold tracking-tight text-white">
        회원가입
      </h1>

      {submitError && (
        <div className="mb-3 rounded-xl bg-[rgba(255,134,153,0.08)] px-4 py-3 text-sm text-status-err shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]">
          {submitError}
        </div>
      )}

      <div className="flex flex-col gap-2.5">
        <Field label="이메일" error={errors.email}>
          <input
            className={inputClass}
            type="email"
            placeholder="name@example.com"
            value={form.email}
            onChange={update('email')}
            required
            autoComplete="email"
          />
        </Field>

        <Field label="아이디" error={errors.username}>
          <input
            className={inputClass}
            type="text"
            placeholder="영문 또는 영문+숫자"
            value={form.username}
            onChange={update('username')}
            required
            autoComplete="username"
          />
        </Field>

        <Input
          label="비밀번호"
          type="password"
          placeholder="영문/숫자/특수문자 중 2종류 이상"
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
      </div>

      <div className="mt-3">
        <Button
          type="submit"
          fullWidth
          size="lg"
          loading={loadingSubmit}
          disabled={!canSubmit}
        >
          계정 생성
        </Button>
      </div>

      <div className="mt-2.5 text-center text-sm font-semibold">
        <Link
          to="/login"
          className="text-ink-soft transition-colors hover:text-white"
        >
          이미 계정이 있으신가요?
        </Link>
      </div>
    </form>
  )
}
