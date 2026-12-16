import { create } from "zustand";
import type { User } from "@/lib/api";

interface AuthState {
  user: User | null;
  /** True once the initial /auth/me request has settled. */
  hydrated: boolean;
  setUser: (user: User | null) => void;
  setHydrated: (hydrated: boolean) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  hydrated: false,
  setUser: (user) => set({ user }),
  setHydrated: (hydrated) => set({ hydrated }),
}));
