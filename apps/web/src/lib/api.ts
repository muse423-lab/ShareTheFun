import type { components } from "@sharethefun/shared";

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
export type MessageListResponse = components["schemas"]["MessageListResponse"];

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
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}${buildQuery(query)}`, {
      credentials: "include",
      ...rest,
      headers: {
        Accept: "application/json",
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
  register: (body: RegisterRequest) =>
    request<AuthResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: body.username,
        email: body.email?.trim() ? body.email.trim() : null,
        password: body.password,
      }),
    }),
  login: (body: LoginRequest) =>
    request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),

  rooms: {
    listPublic: (opts: { limit?: number; offset?: number } = {}) =>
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
    join: (code: string, password?: string) =>
      request<RoomDetail>(`/rooms/${encodeURIComponent(code)}/join`, {
        method: "POST",
        ...(password ? { body: JSON.stringify({ password }) } : {}),
      }),
    leave: (code: string) =>
      request<void>(`/rooms/${encodeURIComponent(code)}/leave`, { method: "POST" }),
    messages: (code: string, opts: { beforeId?: number; limit?: number } = {}) =>
      request<MessageListResponse>(`/rooms/${encodeURIComponent(code)}/messages`, {
        query: opts,
      }),
  },
};
