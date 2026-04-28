import { useEffect, useState } from 'react'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import { userApi } from '@/api/userApi'

const PASSWORD_ALLOWED = /^[A-Za-z0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]+$/

function passwordHasTwoKinds(pw: string) {
  const hasLetter = /[A-Za-z]/.test(pw)
  const hasDigit = /[0-9]/.test(pw)
  const hasSpecial = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(pw)
  return [hasLetter, hasDigit, hasSpecial].filter(Boolean).length >= 2
}

interface PasswordChangeModalProps {
  open: boolean
  onClose: () => void
}

export default function PasswordChangeModal({
  open,
  onClose,
}: PasswordChangeModalProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)

  useEffect(() => {
    if (!open) {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setErrors({})
      setSubmitError('')
      setLoading(false)
      setSuccess(false)
    }
  }, [open])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const next: Record<string, string> = {}
    if (!currentPassword) {
      next.currentPassword = '현재 비밀번호를 입력해주세요.'
    }
    if (!PASSWORD_ALLOWED.test(newPassword)) {
      next.newPassword = '영문, 숫자, 특수문자만 허용됩니다.'
    } else if (!passwordHasTwoKinds(newPassword)) {
      next.newPassword = '영문/숫자/특수문자 중 2종류 이상 포함해야 합니다.'
    } else if (newPassword === currentPassword) {
      next.newPassword = '이전 비밀번호와 다르게 입력해주세요.'
    }
    if (newPassword !== confirmPassword) {
      next.confirmPassword = '비밀번호가 일치하지 않습니다.'
    }
    setErrors(next)
    if (Object.keys(next).length > 0) return

    setSubmitError('')
    setLoading(true)
    try {
      await userApi.changePassword({
        password: currentPassword,
        newPassword,
        confirmPassword,
      })
      setSuccess(true)
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : '비밀번호 수정에 실패했습니다.',
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="비밀번호 수정">
      {success ? (
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <div className="w-12 h-12 rounded-full bg-[rgba(168,255,217,0.12)] flex items-center justify-center shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3),0_0_24px_rgba(168,255,217,0.2)]">
            <svg
              className="w-6 h-6 text-status-ok"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <p className="text-sm text-ink-soft">비밀번호가 변경되었습니다.</p>
          <Button type="button" onClick={onClose} fullWidth>
            확인
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {submitError && (
            <div className="text-sm text-status-err bg-[rgba(255,134,153,0.08)] rounded-lg px-3 py-2 shadow-[inset_0_0_0_1px_rgba(255,134,153,0.3)]">
              {submitError}
            </div>
          )}

          <Input
            label="현재 비밀번호"
            type="password"
            placeholder="현재 비밀번호 입력"
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value)
              setErrors((p) => ({ ...p, currentPassword: '' }))
            }}
            error={errors.currentPassword}
            required
            autoComplete="current-password"
          />

          <Input
            label="새 비밀번호"
            type="password"
            placeholder="영문/숫자/특수문자 중 2종 이상"
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value)
              setErrors((p) => ({ ...p, newPassword: '' }))
            }}
            error={errors.newPassword}
            hint="영문, 숫자, 특수문자 중 최소 2종류 이상 포함"
            required
            autoComplete="new-password"
          />

          <Input
            label="새 비밀번호 확인"
            type="password"
            placeholder="비밀번호 재입력"
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value)
              setErrors((p) => ({ ...p, confirmPassword: '' }))
            }}
            error={errors.confirmPassword}
            required
            autoComplete="new-password"
          />

          <div className="flex gap-2 mt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              fullWidth
              disabled={loading}
            >
              취소
            </Button>
            <Button type="submit" fullWidth loading={loading}>
              변경하기
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
