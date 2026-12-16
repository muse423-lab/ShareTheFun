import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

/**
 * Room media library ("文件管理"). Fetches the flat list of folders and media
 * items for a room and keeps it fresh while mounted; mutations call
 * `invalidate` to refresh every consumer (manage panel, pickers).
 */
export function useRoomFiles(code: string, enabled = true) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["room-files", code],
    queryFn: () => api.rooms.files(code),
    enabled,
    refetchInterval: 5000,
    retry: false,
  });
  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["room-files", code] });
  }, [queryClient, code]);

  return {
    items: query.data?.items ?? [],
    isLoading: enabled && query.isPending,
    error: query.error,
    invalidate,
    refetch: query.refetch,
  };
}
