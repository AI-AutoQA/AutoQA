import { create } from 'zustand'

interface ActiveJobStore {
  activeJobId: number | null
  setActiveJobId: (id: number | null) => void
}

// 전역 공유가 필요한 ID 상태만 Zustand로 관리한다.
// 로그, 페이즈, 결과 등 UI 상태는 각 컴포넌트의 local state로 관리한다.
export const useActiveJobStore = create<ActiveJobStore>((set) => ({
  activeJobId: null,
  setActiveJobId: (id) => set({ activeJobId: id }),
}))
