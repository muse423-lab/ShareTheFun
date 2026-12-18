import { create } from "zustand";

import { setThemeMode, storedThemeMode, type ThemeMode } from "@/lib/material-theme";

interface ThemeStore {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
}

export const useThemeStore = create<ThemeStore>((set, get) => ({
  mode: storedThemeMode(),
  setMode(mode) {
    const tokens = setThemeMode(mode);
    set({ mode: tokens.mode });
  },
  toggle() {
    get().setMode(get().mode === "dark" ? "light" : "dark");
  },
}));
