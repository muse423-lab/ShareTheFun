import type { components } from "@sharethefun/shared";
import { clearAuthToken, getAuthToken, setAuthToken } from "@/lib/auth-token";

export type User = components["schemas"]["User"];
export type RegisterRequest = components["schemas"]["RegisterRequest"];
export type LoginRequest = components["schemas"]["LoginRequest"];
export type AuthResponse = components["schemas"]["AuthResponse"];
export type ErrorResponse = components["schemas"]["ErrorResponse"];

export type RoomVisibility = components["schemas"]["RoomVisibility"];
export type Role = components["schemas"]["Role"];
export type Room = components["schemas"]["Room"];
export type RoomMember = components["schemas"]["RoomMember"];
export type RoomDetail = components["schemas"]["RoomDetail"];
export type RoomListResponse = components["schemas"]["RoomListResponse"];
export type CreateRoomRequest = components["schemas"]["CreateRoomRequest"];
export type UpdateRoomRequest = components["schemas"]["UpdateRoomRequest"];
export type Message = components["schemas"]["Message"];
export type MessageKind = components["schemas"]["MessageKind"];
export type MessageReaction = components["schemas"]["MessageReaction"];
export type MessageListResponse = components["schemas"]["MessageListResponse"];
export type RelayFile = components["schemas"]["RelayFile"];
export type RoomFile = components["schemas"]["RoomFile"];
export type RoomFileListResponse = components["schemas"]["RoomFileListResponse"];
export type RoomFolderCreateRequest = components["schemas"]["RoomFolderCreateRequest"];
export type RoomItemCreateRequest = components["schemas"]["RoomItemCreateRequest"];
export type RoomFileUpdateRequest = components["schemas"]["RoomFileUpdateRequest"];
export type IceConfigResponse = components["schemas"]["IceConfigResponse"];
export type IceServer = components["schemas"]["IceServer"];
export type BilibiliPage = components["schemas"]["BilibiliPage"];
export type BilibiliEpisode = components["schemas"]["BilibiliEpisode"];
export type BilibiliSeason = components["schemas"]["BilibiliSeason"];
export type BilibiliResolveResponse = components["schemas"]["BilibiliResolveResponse"];
export type BilibiliPlayResponse = components["schemas"]["BilibiliPlayResponse"];
export type BilibiliDanmakuItem = components["schemas"]["BilibiliDanmakuItem"];
export type BilibiliDanmakuListResponse =
  components["schemas"]["BilibiliDanmakuListResponse"];
export type BilibiliLiveInfo = components["schemas"]["BilibiliLiveInfo"];
export type BilibiliLivePlayResponse = components["schemas"]["BilibiliLivePlayResponse"];
export type NeteaseSong = components["schemas"]["NeteaseSong"];
export type NeteaseResolveResponse = components["schemas"]["NeteaseResolveResponse"];
export type NeteasePlayResponse = components["schemas"]["NeteasePlayResponse"];
export type NeteaseLyricResponse = components["schemas"]["NeteaseLyricResponse"];
export type QqSong = components["schemas"]["QqSong"];
export type QqResolveResponse = components["schemas"]["QqResolveResponse"];
export type QqPlayResponse = components["schemas"]["QqPlayResponse"];
export type QqLyricResponse = components["schemas"]["QqLyricResponse"];
export type IptvChannel = components["schemas"]["IptvChannel"];
export type IptvChannelListResponse = components["schemas"]["IptvChannelListResponse"];
export type AdminUser = components["schemas"]["AdminUser"];
export type AdminUserListResponse = components["schemas"]["AdminUserListResponse"];
export type AdminRoom = components["schemas"]["AdminRoom"];
export type AdminRoomListResponse = components["schemas"]["AdminRoomListResponse"];
export type UpdateProfileRequest = components["schemas"]["UpdateProfileRequest"];
export type ChangePasswordRequest = components["schemas"]["ChangePasswordRequest"];
/** Third-party platforms that can be bound to the current account. */
export type BindingPlatform = "bilibili" | "netease" | "qq" | "hongguo";
export type PlatformBinding = components["schemas"]["PlatformBinding"];
export type PlatformBindingListResponse =
  components["schemas"]["PlatformBindingListResponse"];
export type BindingQrStartResponse = components["schemas"]["BindingQrStartResponse"];
export type BindingQrStatusResponse = components["schemas"]["BindingQrStatusResponse"];
export type HongguoSmsSendRequest = components["schemas"]["HongguoSmsSendRequest"];
export type HongguoSmsSendResponse = components["schemas"]["HongguoSmsSendResponse"];
export type HongguoSmsLoginRequest = components["schemas"]["HongguoSmsLoginRequest"];
export type HongguoSmsMfaDirection = components["schemas"]["HongguoSmsMfaDirection"];
export type HongguoSmsMfaChallenge = components["schemas"]["HongguoSmsMfaChallenge"];
export type HongguoSmsMfaVerifyRequest =
  components["schemas"]["HongguoSmsMfaVerifyRequest"];
export type CloudStorage = components["schemas"]["CloudStorage"];
export type CloudStorageListResponse = components["schemas"]["CloudStorageListResponse"];
export type CloudStorageCreateRequest = components["schemas"]["CloudStorageCreateRequest"];
export type CloudStorageEntry = components["schemas"]["CloudStorageEntry"];
export type CloudStorageEntryListResponse =
  components["schemas"]["CloudStorageEntryListResponse"];
export type CloudStorageScanResponse = components["schemas"]["CloudStorageScanResponse"];
export type CloudStorageType = components["schemas"]["CloudStorage"]["type"];
export type CloudStorageStatus = components["schemas"]["CloudStorage"]["status"];
export type CloudStorageSearchResponse =
  components["schemas"]["CloudStorageSearchResponse"];
export type CloudRoomLyricResponse =
  components["schemas"]["CloudRoomLyricResponse"];
export type BilibiliSearchItem = components["schemas"]["BilibiliSearchItem"];
export type BilibiliSearchResponse = components["schemas"]["BilibiliSearchResponse"];
export type NeteaseSearchItem = components["schemas"]["NeteaseSearchItem"];
export type NeteaseSearchPlaylist = components["schemas"]["NeteaseSearchPlaylist"];
export type NeteaseSearchResponse = components["schemas"]["NeteaseSearchResponse"];
export type QqSearchItem = components["schemas"]["QqSearchItem"];
export type QqSearchPlaylist = components["schemas"]["QqSearchPlaylist"];
export type QqSearchResponse = components["schemas"]["QqSearchResponse"];
export type HongguoConfigResponse = components["schemas"]["HongguoConfigResponse"];
export type HongguoDrama = components["schemas"]["HongguoDrama"];
export type HongguoSearchResponse = components["schemas"]["HongguoSearchResponse"];
export type HongguoEpisode = components["schemas"]["HongguoEpisode"];
export type HongguoEpisodesResponse = components["schemas"]["HongguoEpisodesResponse"];
export type HongguoPlayResponse = components["schemas"]["HongguoPlayResponse"];
export type RoomInvite = components["schemas"]["RoomInvite"];
export type RoomInviteInfo = components["schemas"]["RoomInviteInfo"];
export type Notification = components["schemas"]["Notification"];
export type NotificationType = components["schemas"]["NotificationType"];
export type NotificationListResponse =
  components["schemas"]["NotificationListResponse"];

/** Error thrown for non-2xx API responses, carrying the server error envelope. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions extends RequestInit {
  query?: Record<string, string | number | undefined | null>;
}

function buildQuery(query?: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function request<T>(path: string, init: RequestOptions = {}): Promise<T> {
  const { query, ...rest } = init;
  const token = getAuthToken();
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}${buildQuery(query)}`, {
      ...rest,
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(rest.body ? { "Content-Type": "application/json" } : {}),
        ...rest.headers,
      },
    });
  } catch {
    throw new ApiError("网络连接失败，请检查网络后重试", "network_error", 0);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON body; handled below
  }

  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/login" && path !== "/auth/register") {
      clearAuthToken();
    }
    const envelope = data as Partial<ErrorResponse> | null;
    throw new ApiError(
      envelope?.error?.message ?? "请求失败，请稍后再试",
      envelope?.error?.code ?? "unknown_error",
      res.status,
    );
  }

  return data as T;
}

export const api = {
  me: () => request<AuthResponse>("/auth/me"),
  register: async (body: RegisterRequest) => {
    const res = await request<AuthResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: body.username,
        email: body.email?.trim() ? body.email.trim() : null,
        password: body.password,
      }),
    });
    if (res.token) setAuthToken(res.token);
    return res;
  },
  login: async (body: LoginRequest) => {
    const res = await request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (res.token) setAuthToken(res.token);
    return res;
  },
  logout: async () => {
    try {
      await request<void>("/auth/logout", { method: "POST" });
    } finally {
      clearAuthToken();
    }
  },
  updateProfile: (body: UpdateProfileRequest) =>
    request<AuthResponse>("/auth/me", { method: "PATCH", body: JSON.stringify(body) }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>("/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword } satisfies ChangePasswordRequest),
    }),
  bindings: {
    list: () => request<PlatformBindingListResponse>("/auth/me/bindings"),
    startQr: (platform: BindingPlatform) =>
      request<BindingQrStartResponse>(`/auth/me/bindings/${platform}/qr`, { method: "POST" }),
    pollQr: (platform: BindingPlatform, sessionId: string) =>
      request<BindingQrStatusResponse>(
        `/auth/me/bindings/${platform}/qr/${encodeURIComponent(sessionId)}`,
      ),
    submitCaptcha: (platform: BindingPlatform, sessionId: string, captcha: string) =>
      request<void>(
        `/auth/me/bindings/${platform}/qr/${encodeURIComponent(sessionId)}/captcha`,
        { method: "POST", body: JSON.stringify({ captcha }) },
      ),
    remove: (platform: BindingPlatform) =>
      request<void>(`/auth/me/bindings/${platform}`, { method: "DELETE" }),
    sendHongguoSms: (body: HongguoSmsSendRequest) =>
      request<HongguoSmsSendResponse>("/auth/me/bindings/hongguo/sms/send", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    loginHongguoSms: (body: HongguoSmsLoginRequest) =>
      request<BindingQrStatusResponse>("/auth/me/bindings/hongguo/sms/login", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    verifyHongguoSmsMfa: (body: HongguoSmsMfaVerifyRequest) =>
      request<BindingQrStatusResponse>("/auth/me/bindings/hongguo/sms/mfa/verify", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    startHongguoSmsMfaQr: () =>
      request<BindingQrStartResponse>("/auth/me/bindings/hongguo/sms/mfa/qr", {
        method: "POST",
      }),
    pollHongguoSmsMfaQr: (sessionId: string) =>
      request<BindingQrStatusResponse>(
        `/auth/me/bindings/hongguo/sms/mfa/qr/${encodeURIComponent(sessionId)}`,
      ),
  },

  storage: {
    list: () => request<CloudStorageListResponse>("/auth/me/storages"),
    create: (body: CloudStorageCreateRequest) =>
      request<CloudStorage>("/auth/me/storages", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    update: (storageId: string, body: CloudStorageCreateRequest) =>
      request<CloudStorage>(`/auth/me/storages/${encodeURIComponent(storageId)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    remove: (storageId: string) =>
      request<void>(`/auth/me/storages/${encodeURIComponent(storageId)}`, {
        method: "DELETE",
      }),
    test: (storageId: string) =>
      request<CloudStorage>(`/auth/me/storages/${encodeURIComponent(storageId)}/test`, {
        method: "POST",
      }),
    entries: (
      storageId: string,
      path = "",
      category?: "watch" | "listen",
    ) =>
      request<CloudStorageEntryListResponse>(
        `/auth/me/storages/${encodeURIComponent(storageId)}/entries`,
        { query: { path, category } },
      ),
    scan: (
      storageId: string,
      opts: { path?: string; category: "watch" | "listen"; limit?: number },
    ) =>
      request<CloudStorageScanResponse>(
        `/auth/me/storages/${encodeURIComponent(storageId)}/scan`,
        { query: opts },
      ),
    search: (
      storageId: string,
      opts: {
        q: string;
        category: "watch" | "listen";
        limit?: number;
        offset?: number;
      },
    ) =>
      request<CloudStorageSearchResponse>(
        `/auth/me/storages/${encodeURIComponent(storageId)}/search`,
        { query: opts },
      ),
  },

  notifications: {
    list: () => request<NotificationListResponse>("/notifications"),
    markRead: (id: string) =>
      request<void>(`/notifications/${encodeURIComponent(id)}/read`, {
        method: "POST",
      }),
    markAllRead: () =>
      request<void>("/notifications/read-all", { method: "POST" }),
    clearRead: () =>
      request<void>("/notifications/read", { method: "DELETE" }),
  },

  invites: {
    open: (token: string) =>
      request<RoomInviteInfo>(`/invites/${encodeURIComponent(token)}/open`, {
        method: "POST",
      }),
  },

  rtc: {
    ice: () => request<IceConfigResponse>("/rtc/ice"),
  },

  admin: {
    users: (opts: { q?: string; limit?: number; offset?: number } = {}) =>
      request<AdminUserListResponse>("/admin/users", { query: opts }),
    updateUserStatus: (userId: string, status: "active" | "banned") =>
      request<AdminUser>(`/admin/users/${encodeURIComponent(userId)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    deleteUser: (userId: string) =>
      request<void>(`/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" }),
    resetUserPassword: (userId: string, password: string) =>
      request<void>(`/admin/users/${encodeURIComponent(userId)}/password`, {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
    rooms: (opts: { q?: string; limit?: number; offset?: number } = {}) =>
      request<AdminRoomListResponse>("/admin/rooms", { query: opts }),
    deleteRoom: (code: string) =>
      request<void>(`/admin/rooms/${encodeURIComponent(code)}`, { method: "DELETE" }),
  },

  bilibili: {
    resolve: (input: string) =>
      request<BilibiliResolveResponse>("/bilibili/resolve", { query: { input } }),
    search: (
      q: string,
      type: "all" | "video" | "bangumi" | "live" = "all",
      page = 1,
    ) =>
      request<BilibiliSearchResponse>("/bilibili/search", {
        query: { q, type, page },
      }),
    play: (bvid: string, cid: number, room?: string) =>
      request<BilibiliPlayResponse>("/bilibili/play", {
        query: { bvid, cid, ...(room ? { room } : {}) },
      }),
    danmaku: (cid: number) =>
      request<BilibiliDanmakuListResponse>("/bilibili/danmaku", { query: { cid } }),
    livePlay: (roomId: number, direct: boolean) =>
      request<BilibiliLivePlayResponse>("/bilibili/live/play", {
        query: { roomId, direct: direct ? 1 : 0 },
      }),
  },

  netease: {
    resolve: (input: string, room?: string) =>
      request<NeteaseResolveResponse>("/netease/resolve", {
        query: { input, ...(room ? { room } : {}) },
      }),
    search: (
      q: string,
      type: "song" | "playlist" = "song",
      page = 1,
    ) =>
      request<NeteaseSearchResponse>("/netease/search", {
        query: { q, type, page },
      }),
    play: (id: number, room?: string) =>
      request<NeteasePlayResponse>("/netease/play", {
        query: { id, ...(room ? { room } : {}) },
      }),
    lyric: (id: number) =>
      request<NeteaseLyricResponse>("/netease/lyric", { query: { id } }),
  },

  iptv: {
    channels: (
      opts: { url?: string; q?: string; group?: string; limit?: number; offset?: number } = {},
    ) => request<IptvChannelListResponse>("/iptv/channels", { query: opts }),
  },

  qqmusic: {
    resolve: (input: string) =>
      request<QqResolveResponse>("/qqmusic/resolve", { query: { input } }),
    search: (
      q: string,
      type: "song" | "playlist" = "song",
      page = 1,
    ) =>
      request<QqSearchResponse>("/qqmusic/search", {
        query: { q, type, page },
      }),
    play: (mid: string, room?: string) =>
      request<QqPlayResponse>("/qqmusic/play", {
        query: { mid, ...(room ? { room } : {}) },
      }),
    lyric: (mid: string) =>
      request<QqLyricResponse>("/qqmusic/lyric", { query: { mid } }),
  },

  hongguo: {
    config: () => request<HongguoConfigResponse>("/hongguo/config"),
    search: (q: string, page = 1) =>
      request<HongguoSearchResponse>("/hongguo/search", { query: { q, page } }),
    episodes: (dramaId: string) =>
      request<HongguoEpisodesResponse>("/hongguo/episodes", { query: { dramaId } }),
    play: (dramaId: string, episodeId: string, room?: string) =>
      request<HongguoPlayResponse>("/hongguo/play", {
        query: { dramaId, episodeId, ...(room ? { room } : {}) },
        cache: "no-store",
      }),
  },

  rooms: {
    listPublic: (opts: { limit?: number; offset?: number; q?: string } = {}) =>
      request<RoomListResponse>("/rooms", { query: opts }),
    listMine: (opts: { limit?: number; offset?: number } = {}) =>
      request<RoomListResponse>("/rooms/mine", { query: opts }),
    create: (body: CreateRoomRequest) =>
      request<RoomDetail>("/rooms", { method: "POST", body: JSON.stringify(body) }),
    get: (code: string) => request<RoomDetail>(`/rooms/${encodeURIComponent(code)}`),
    update: (code: string, body: UpdateRoomRequest) =>
      request<RoomDetail>(`/rooms/${encodeURIComponent(code)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    remove: (code: string) =>
      request<void>(`/rooms/${encodeURIComponent(code)}`, { method: "DELETE" }),
    join: (code: string, password?: string, inviteToken?: string) => {
      const body: { password?: string; inviteToken?: string } = {};
      if (password) body.password = password;
      if (inviteToken) body.inviteToken = inviteToken;
      return request<RoomDetail>(`/rooms/${encodeURIComponent(code)}/join`, {
        method: "POST",
        ...(Object.keys(body).length ? { body: JSON.stringify(body) } : {}),
      });
    },
    createInvite: (code: string) =>
      request<RoomInvite>(`/rooms/${encodeURIComponent(code)}/invites`, {
        method: "POST",
      }),
    leave: (code: string) =>
      request<void>(`/rooms/${encodeURIComponent(code)}/leave`, { method: "POST" }),
    updateMemberRole: (code: string, userId: string, role: "admin" | "member") =>
      request<void>(
        `/rooms/${encodeURIComponent(code)}/members/${encodeURIComponent(userId)}`,
        { method: "PATCH", body: JSON.stringify({ role }) },
      ),
    kickMember: (code: string, userId: string) =>
      request<void>(
        `/rooms/${encodeURIComponent(code)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),
    transferOwner: (code: string, userId: string) =>
      request<void>(`/rooms/${encodeURIComponent(code)}/transfer`, {
        method: "POST",
        body: JSON.stringify({ userId }),
      }),
    files: (code: string) =>
      request<RoomFileListResponse>(`/rooms/${encodeURIComponent(code)}/files`),
    createFolder: (code: string, body: RoomFolderCreateRequest) =>
      request<RoomFile>(`/rooms/${encodeURIComponent(code)}/files/folders`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    createItem: (code: string, body: RoomItemCreateRequest) =>
      request<RoomFile>(`/rooms/${encodeURIComponent(code)}/files/items`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    lyric: (code: string, fileId: string) =>
      request<CloudRoomLyricResponse>(
        `/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}/lyric`,
      ),
    renameFile: (code: string, fileId: string, body: RoomFileUpdateRequest) =>
      request<RoomFile>(
        `/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}`,
        { method: "PATCH", body: JSON.stringify(body) },
      ),
    removeFile: (code: string, fileId: string) =>
      request<void>(
        `/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}`,
        { method: "DELETE" },
      ),
    messages: (code: string, opts: { beforeId?: number; limit?: number } = {}) =>
      request<MessageListResponse>(`/rooms/${encodeURIComponent(code)}/messages`, {
        query: opts,
      }),
    /** Upload a local audio/video file to the room's ephemeral relay (XHR for progress). */
    uploadRelay: (
      code: string,
      file: File,
      onProgress?: (percent: number) => void,
    ): Promise<RelayFile> =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `/api/v1/rooms/${encodeURIComponent(code)}/relay`);
        const token = getAuthToken();
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.responseType = "json";
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && onProgress) {
            onProgress(Math.round((event.loaded / event.total) * 100));
          }
        };
        xhr.onerror = () => {
          reject(new ApiError("网络连接失败，请检查网络后重试", "network_error", 0));
        };
        xhr.onload = () => {
          let data: unknown = xhr.response;
          if (typeof data === "string") {
            try {
              data = JSON.parse(data);
            } catch {
              data = null;
            }
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data as RelayFile);
            return;
          }
          const envelope = data as Partial<ErrorResponse> | null;
          reject(
            new ApiError(
              envelope?.error?.message ?? "上传失败，请稍后再试",
              envelope?.error?.code ?? "unknown_error",
              xhr.status,
            ),
          );
        };
        const form = new FormData();
        form.append("file", file);
        xhr.send(form);
      }),
  },
};
