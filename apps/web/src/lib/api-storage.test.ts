import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "./api";

function mockFetchOk(payload: unknown) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => ({
    status: 200,
    ok: true,
    json: async () => payload,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api.storage.entries", () => {
  it("requests the entries endpoint without category for legacy callers", async () => {
    const fetchMock = mockFetchOk({ path: "", items: [] });
    vi.stubGlobal("fetch", fetchMock);

    await api.storage.entries("storage-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/v1/auth/me/storages/storage-1/entries",
    );
  });

  it("sends path and category as query parameters", async () => {
    const fetchMock = mockFetchOk({ path: "mroot/albums", items: [] });
    vi.stubGlobal("fetch", fetchMock);

    await api.storage.entries("storage-1", "mroot/albums", "listen");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/v1/auth/me/storages/storage-1/entries?path=mroot%2Falbums&category=listen",
    );
  });

  it("sends category even for the root path", async () => {
    const fetchMock = mockFetchOk({ path: "", items: [] });
    vi.stubGlobal("fetch", fetchMock);

    await api.storage.entries("storage-1", "", "watch");

    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/v1/auth/me/storages/storage-1/entries?category=watch",
    );
  });
});
