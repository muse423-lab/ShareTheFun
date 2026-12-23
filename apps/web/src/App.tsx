import { useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { ApiError, api } from "@/lib/api";
import AuthPage from "@/pages/AuthPage";
import HomePage from "@/pages/HomePage";
import RoomPage from "@/pages/RoomPage";
import AdminPage from "@/pages/AdminPage";
import ProfilePage from "@/pages/ProfilePage";
import { useAuthStore } from "@/stores/auth";

function useSession() {
  const setUser = useAuthStore((s) => s.setUser);
  const setHydrated = useAuthStore((s) => s.setHydrated);

  const query = useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      try {
        return (await api.me()).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!query.isPending) {
      setUser(query.data ?? null);
      setHydrated(true);
    }
  }, [query.isPending, query.data, setUser, setHydrated]);
}

function Splash() {
  return (
    <div className="bg-night flex min-h-screen items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-primary">
        <Loader2 className="h-7 w-7 animate-spin" />
        <span className="text-xs font-bold text-muted-foreground">
          ShareTheFun
        </span>
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, hydrated } = useAuthStore();
  const location = useLocation();
  if (!hydrated) return <Splash />;
  if (!user) {
    return (
      <Navigate
        to="/auth"
        state={{ from: `${location.pathname}${location.search}` }}
        replace
      />
    );
  }
  return children;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { user, hydrated } = useAuthStore();
  if (!hydrated) return <Splash />;
  if (user) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  useSession();

  return (
    <Routes>
      <Route
        path="/auth"
        element={
          <GuestOnly>
            <AuthPage />
          </GuestOnly>
        }
      />
      <Route
        path="/"
        element={
          <RequireAuth>
            <HomePage />
          </RequireAuth>
        }
      />
      <Route
        path="/rooms/:code"
        element={
          <RequireAuth>
            <RoomPage />
          </RequireAuth>
        }
      />
      <Route
        path="/settings"
        element={
          <RequireAuth>
            <ProfilePage />
          </RequireAuth>
        }
      />
      <Route
        path="/admin"
        element={
          <RequireAuth>
            <AdminPage />
          </RequireAuth>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
