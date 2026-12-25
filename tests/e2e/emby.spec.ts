import { expect, request as playwrightRequest, test } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  PASSWORD,
  cleanupTestRooms,
  createPublicRoom,
  newUserWithContext,
} from "./helpers";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function sendJSON(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const MOVIE = {
  Id: "movie1",
  Name: "Test Movie",
  Type: "Movie",
  RunTimeTicks: 6000000000,
  ImageTags: { Primary: "tag-movie" },
  MediaSources: [
    {
      Id: "ms-movie",
      Container: "mp4",
      Size: 1000,
      MediaStreams: [{ Type: "Video", Height: 1080 }],
    },
  ],
};

const SERIES = { Id: "series1", Name: "Test Series", Type: "Series", IsFolder: true };
const SEASON = { Id: "season1", Name: "Season 1", Type: "Season", IsFolder: true };
const EPISODE = {
  Id: "episode1",
  Name: "First Episode",
  Type: "Episode",
  SeriesName: "Test Series",
  ParentIndexNumber: 1,
  IndexNumber: 1,
  MediaSources: [{ Id: "ms-ep", Container: "mkv", Size: 500 }],
};
const ALBUM = { Id: "album1", Name: "Test Album", Type: "MusicAlbum", IsFolder: true };
const SONG = {
  Id: "song1",
  Name: "Test Song",
  Type: "Audio",
  Album: "Test Album",
  AlbumId: "album1",
  AlbumPrimaryImageTag: "tag-album",
  Artists: ["Test Artist"],
  RunTimeTicks: 1200000000,
  MediaSources: [{ Id: "ms-song", Container: "flac", Size: 2000 }],
};

function startMockEmby(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = parsed.pathname;
    const q = parsed.searchParams;
    if (path === "/Users/AuthenticateByName" && method === "POST") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        let body: { Username?: string; Pw?: string } = {};
        try {
          body = JSON.parse(raw) as { Username?: string; Pw?: string };
        } catch {
          // ignore
        }
        if (body.Username === "media" && body.Pw === "pw") {
          sendJSON(res, {
            AccessToken: "mock-token",
            User: { Id: "user1", Name: "media" },
          });
        } else {
          sendJSON(res, { error: "bad credentials" }, 401);
        }
      });
      return;
    }
    if (req.headers["x-emby-token"] !== "mock-token") {
      sendJSON(res, { error: "unauthorized" }, 401);
      return;
    }
    const json = (body: unknown) => sendJSON(res, body);
    if (path === "/Users/user1/Views") {
      json({
        Items: [
          { Id: "lib-movies", Name: "电影", CollectionType: "movies" },
          { Id: "lib-music", Name: "音乐", CollectionType: "music" },
        ],
      });
      return;
    }
    if (path.startsWith("/Users/user1/Items/")) {
      const id = path.slice("/Users/user1/Items/".length);
      const item = [MOVIE, SERIES, SEASON, EPISODE, ALBUM, SONG].find((x) => x.Id === id);
      if (id === "lib-movies") json({ Id: id, Name: "电影" });
      else if (item) json(item);
      else sendJSON(res, { error: "not found" }, 404);
      return;
    }
    if (path === "/Users/user1/Items") {
      const parent = q.get("ParentId") ?? "";
      const term = (q.get("SearchTerm") ?? "").toLowerCase();
      const include = q.get("IncludeItemTypes") ?? "";
      if (term) {
        if (include.includes("Audio") && !include.includes("MusicAlbum")) {
          json({ Items: term.includes("song") || term.includes("test") ? [SONG] : [], TotalRecordCount: 1 });
        } else if (include.includes("MusicAlbum")) {
          json({ Items: [], TotalRecordCount: 0 });
        } else {
          json({ Items: [MOVIE], TotalRecordCount: 1 });
        }
        return;
      }
      if (parent === "lib-movies") json({ Items: [MOVIE, SERIES], TotalRecordCount: 2 });
      else if (parent === "series1") json({ Items: [SEASON], TotalRecordCount: 1 });
      else if (parent === "season1") json({ Items: [EPISODE], TotalRecordCount: 1 });
      else if (parent === "lib-music") json({ Items: [ALBUM], TotalRecordCount: 1 });
      else if (parent === "album1") json({ Items: [SONG], TotalRecordCount: 1 });
      else if (parent === "episode1" || parent === "song1") json({ Items: [], TotalRecordCount: 0 });
      else sendJSON(res, { error: "not found" }, 404);
      return;
    }
    if (path.includes("/Images/Primary")) {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(TINY_PNG.length) });
      res.end(method === "HEAD" ? undefined : TINY_PNG);
      return;
    }
    if (path === "/Items/movie1/PlaybackInfo" && method === "POST") {
      json({ MediaSources: [], PlaySessionId: "ps1" });
      return;
    }
    if (/\/videos\/movie1\/master\.m3u8$/i.test(path)) {
      res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
      res.end(
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nmain.m3u8?api_key=SECRET&PlaySessionId=ps1\n",
      );
      return;
    }
    if (/\/videos\/movie1\/main\.m3u8$/i.test(path)) {
      res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
      res.end("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts?api_key=SECRET\n");
      return;
    }
    if (/\/videos\/movie1\/seg0\.ts$/i.test(path)) {
      res.writeHead(200, { "Content-Type": "video/mp2t" });
      res.end(method === "HEAD" ? undefined : "SEGDATA");
      return;
    }
    if (/\/videos\/movie1\/stream$/i.test(path)) {
      const range = req.headers.range;
      if (range) {
        res.writeHead(206, {
          "Content-Type": "video/mp4",
          "Content-Range": "bytes 0-3/9",
          "Content-Length": "4",
        });
        res.end("FAKE");
        return;
      }
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": "9" });
      res.end(method === "HEAD" ? undefined : "FAKEVIDEO");
      return;
    }
    if (/\/audio\/song1\/stream\.mp3$/i.test(path)) {
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": "7" });
      res.end("FAKEMP3");
      return;
    }
    if (/\/audio\/song1\/stream$/i.test(path)) {
      res.writeHead(200, { "Content-Type": "audio/flac", "Content-Length": "9" });
      res.end("FAKEAUDIO");
      return;
    }
    if (/\/audio\/song1\/lyrics$/i.test(path)) {
      json({
        Lyrics: [
          { Text: "Line One", Start: 10000000 },
          { Text: "Line Two", Start: 50000000 },
        ],
      });
      return;
    }
    sendJSON(res, { error: "not found", path }, 404);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

test.afterEach(async () => {
  await cleanupTestRooms();
});

test("Emby connection browse search add stream fallback and lyrics", async ({ browser }) => {
  const mock = await startMockEmby();
  try {
    const alice = await newUserWithContext(browser, "alice");
    const page = alice.page;

    await page.goto("/settings?tab=storages");
    await page.getByRole("button", { name: "添加连接", exact: true }).click();
    const form = page.locator("[data-stf-storage-form]");
    await expect(form).toBeVisible();
    await form.getByRole("button", { name: /Emby/ }).first().click();
    await page.fill("#storage-name", "Mock Emby");
    await page.fill("#storage-endpoint", mock.url);
    await page.fill("#storage-media-username", "media");
    await page.fill("#storage-media-password", "pw");
    await page.getByRole("button", { name: "保存并检测", exact: true }).click();
    const card = page.locator("[data-stf-storage]").filter({ hasText: "Mock Emby" });
    await expect(card).toHaveAttribute("data-stf-storage-status", "valid");

    await page.goto("/");
    const roomCode = await createPublicRoom(page, "Emby Room");
    await page.getByRole("tab", { name: "管理" }).click();
    const files = page.locator("[data-stf-files-section]");

    // Add a movie from the library browser.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    const picker = dialog.locator("[data-stf-cloud-picker]");
    await expect(picker.getByRole("button", { name: /^电影/ })).toBeVisible();
    await picker.getByRole("button", { name: /^电影/ }).click();
    const movieRow = picker.locator("[data-stf-cloud-row]", { hasText: "Test Movie" });
    await expect(movieRow).toBeVisible();
    await expect(movieRow.locator("img")).toBeVisible();
    await expect(movieRow).toContainText("电影");
    await movieRow.locator('input[type="checkbox"]').check();
    await expect(dialog.getByRole("button", { name: "添加所选（1）" })).toBeEnabled();
    await dialog.getByRole("button", { name: "添加所选（1）" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(files.locator("li", { hasText: "Test Movie" })).toBeVisible();

    // Import a series container recursively (Season -> Episode).
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    const picker2 = dialog.locator("[data-stf-cloud-picker]");
    await picker2.getByRole("button", { name: /^电影/ }).click();
    const seriesRow = picker2.locator("[data-stf-cloud-row]", { hasText: "Test Series" });
    await expect(seriesRow).toBeVisible();
    await seriesRow.getByRole("button", { name: "导入文件夹" }).click();
    await expect(picker2.locator("[data-stf-cloud-folder-preview]")).toContainText("Test Series");
    await dialog.getByRole("button", { name: "导入文件夹（1 项）" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(files.locator("li", { hasText: "Test Series" })).toBeVisible();

    // Direct play failure automatically falls back to media-server HLS.
    const hlsFallbackRequest = page.waitForRequest(
      (req) => req.url().includes("/stream") && req.url().includes("hls=1"),
      { timeout: 15_000 },
    );
    await files
      .locator("li", { hasText: "Test Movie" })
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    await hlsFallbackRequest;

    // Add music through server-side keyword search.
    await files.locator("[data-stf-files-category] button").filter({ hasText: "一起听" }).click();
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    const picker3 = dialog.locator("[data-stf-cloud-picker]");
    const searchInput = picker3.locator("[data-stf-cloud-search-input]");
    await expect(searchInput).toBeVisible();
    await searchInput.fill("test");
    await searchInput.press("Enter");
    const songRow = picker3.locator("[data-stf-cloud-row]", { hasText: "Test Song" });
    await expect(songRow).toBeVisible();
    await expect(songRow).toContainText("Test Artist");
    await songRow.locator('input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "添加所选（1）" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const songItem = files.locator("li", { hasText: "Test Song" });
    await expect(songItem).toBeVisible();

    // Play the song: album/artist, cover and media-server lyrics load.
    await songItem.getByRole("button", { name: "一起听", exact: true }).click();
    await expect(page.locator("[data-stf-listen-title]")).toContainText("Test Song");
    await expect(page.locator("[data-stf-lyrics]")).toContainText("Line One");
    await expect(page.locator('img[src*="/cover?"]').first()).toBeVisible();

    // Verify stream, HLS fallback, transcode, cover and lyric endpoints.
    const api = await playwrightRequest.newContext({ baseURL: "http://localhost:5173" });
    try {
      const login = await api.post("/api/v1/auth/login", {
        data: { identifier: alice.username, password: PASSWORD },
      });
      expect(login.ok()).toBeTruthy();
      const { token } = (await login.json()) as { token: string };
      const headers = { Authorization: `Bearer ${token}` };
      const filesRes = await api.get(`/api/v1/rooms/${roomCode}/files`, { headers });
      expect(filesRes.ok()).toBeTruthy();
      const { items: roomFiles } = (await filesRes.json()) as {
        items: Array<{
          id: string;
          name: string;
          source: string;
          storageType?: string;
          album?: string;
          artist?: string;
          url: string;
          mediaType: string;
        }>;
      };
      const videoFile = roomFiles.find((f) => f.name === "Test Movie");
      const audioFile = roomFiles.find((f) => f.name === "Test Song");
      expect(videoFile?.source).toBe("storage");
      expect(videoFile?.storageType).toBe("emby");
      expect(audioFile?.storageType).toBe("emby");
      expect(audioFile?.artist).toBe("Test Artist");
      expect(audioFile?.album).toBe("Test Album");

      const stream = await api.get(videoFile!.url, { headers });
      expect(stream.status()).toBe(200);
      expect(await stream.text()).toBe("FAKEVIDEO");
      const ranged = await api.get(videoFile!.url, { headers: { ...headers, Range: "bytes=0-3" } });
      expect(ranged.status()).toBe(206);
      expect(await ranged.text()).toBe("FAKE");

      const hlsRes = await api.get(`${videoFile!.url}&hls=1`, { headers });
      expect(hlsRes.status()).toBe(200);
      expect(hlsRes.headers()["content-type"]).toContain("mpegurl");
      const master = await hlsRes.text();
      expect(master).toContain("/api/v1/rooms/");
      expect(master).toMatch(/\/hls\?(?:[^\s]*&)?url=/);
      expect(master).not.toContain("SECRET");
      const mediaPlaylistUrl = master
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("/api/v1/"));
      expect(mediaPlaylistUrl).toBeTruthy();
      const mediaRes = await api.get(mediaPlaylistUrl!, { headers });
      expect(mediaRes.ok()).toBeTruthy();
      const mediaPlaylist = await mediaRes.text();
      expect(mediaPlaylist).toContain("seg0.ts");
      const segmentUrl = mediaPlaylist
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("/api/v1/"));
      expect(segmentUrl).toBeTruthy();
      const segmentRes = await api.get(segmentUrl!, { headers });
      expect(segmentRes.status()).toBe(200);
      expect(await segmentRes.text()).toBe("SEGDATA");

      const audioTranscode = await api.get(`${audioFile!.url}&transcode=1`, { headers });
      expect(audioTranscode.status()).toBe(200);
      expect(await audioTranscode.text()).toBe("FAKEMP3");

      const audioBase = audioFile!.url.replace(/\/stream\?.*$/, "/stream");
      const coverRes = await api.get(`${audioBase.replace(/\/stream$/, "/cover")}`, { headers });
      expect(coverRes.status()).toBe(200);
      expect(coverRes.headers()["content-type"]).toContain("image/png");
      expect((await coverRes.body()).length).toBeGreaterThan(0);

      const lyricRes = await api.get(`${audioBase.replace(/\/stream$/, "/lyric")}`, { headers });
      expect(lyricRes.ok()).toBeTruthy();
      expect((await lyricRes.json()).lyric).toContain("[00:01.00]Line One");
    } finally {
      await api.dispose();
    }
  } finally {
    await mock.close();
  }
});
