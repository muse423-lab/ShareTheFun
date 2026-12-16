import type { components } from "@sharethefun/shared";

export type User = components["schemas"]["User"];
export type RegisterRequest = components["schemas"]["RegisterRequest"];
export type LoginRequest = components["schemas"]["LoginRequest"];
export type AuthResponse = components["schemas"]["AuthResponse"];
export type ErrorResponse = components["schemas"]["ErrorResponse"];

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

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      credentials: "include",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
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
};
