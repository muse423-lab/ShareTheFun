import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Check,
  Clapperboard,
  Database,
  Film,
  FolderOpen,
  HardDrive,
  Library,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  api,
  ApiError,
  type CloudStorage,
  type CloudStorageCreateRequest,
} from "@/lib/api";
import { cn } from "@/lib/utils";

type StorageKind = "minio" | "webdav" | "openlist" | "emby" | "jellyfin" | "fnos";

function isMediaServerKind(kind: StorageKind): boolean {
  return kind === "emby" || kind === "jellyfin";
}

function isFnosKind(kind: StorageKind): boolean {
  return kind === "fnos";
}

/** Kinds without bucket/root path/public URL fields. */
function isPathlessKind(kind: StorageKind): boolean {
  return isMediaServerKind(kind) || isFnosKind(kind);
}

interface StorageFormState {
  id?: string;
  name: string;
  type: StorageKind;
  endpoint: string;
  bucket: string;
  rootPath: string;
  publicBaseUrl: string;
  accessKey: string;
  secretKey: string;
  region: string;
  token: string;
  username: string;
  password: string;
}

const EMPTY_FORM: StorageFormState = {
  name: "",
  type: "minio",
  endpoint: "",
  bucket: "",
  rootPath: "",
  publicBaseUrl: "",
  accessKey: "",
  secretKey: "",
  region: "",
  token: "",
  username: "",
  password: "",
};

const KIND_META: Record<
  StorageKind,
  { labelKey: "profile.storages.kind.minio" | "profile.storages.kind.webdav" | "profile.storages.kind.openlist" | "profile.storages.kind.emby" | "profile.storages.kind.jellyfin" | "profile.storages.kind.fnos"; descKey: "profile.storages.kind.minioDesc" | "profile.storages.kind.webdavDesc" | "profile.storages.kind.openlistDesc" | "profile.storages.kind.embyDesc" | "profile.storages.kind.jellyfinDesc" | "profile.storages.kind.fnosDesc"; badge: string; icon: typeof Database }
> = {
  minio: {
    labelKey: "profile.storages.kind.minio",
    descKey: "profile.storages.kind.minioDesc",
    badge: "S3",
    icon: Database,
  },
  webdav: {
    labelKey: "profile.storages.kind.webdav",
    descKey: "profile.storages.kind.webdavDesc",
    badge: "DAV",
    icon: FolderOpen,
  },
  openlist: {
    labelKey: "profile.storages.kind.openlist",
    descKey: "profile.storages.kind.openlistDesc",
    badge: "OL",
    icon: Server,
  },
  emby: {
    labelKey: "profile.storages.kind.emby",
    descKey: "profile.storages.kind.embyDesc",
    badge: "EM",
    icon: Clapperboard,
  },
  jellyfin: {
    labelKey: "profile.storages.kind.jellyfin",
    descKey: "profile.storages.kind.jellyfinDesc",
    badge: "JF",
    icon: Film,
  },
  fnos: {
    labelKey: "profile.storages.kind.fnos",
    descKey: "profile.storages.kind.fnosDesc",
    badge: "FN",
    icon: Library,
  },
};

const STORAGE_KINDS: StorageKind[] = [
  "minio",
  "webdav",
  "openlist",
  "emby",
  "jellyfin",
  "fnos",
];

function statusLabelKey(status: CloudStorage["status"]) {
  if (status === "valid") return "profile.storages.status.valid" as const;
  if (status === "invalid") return "profile.storages.status.invalid" as const;
  return "profile.storages.status.untested" as const;
}

/** Cloud storage connection management shown in the personal settings page. */
export function StorageSettingsPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const storagesQuery = useQuery({
    queryKey: ["storages"],
    queryFn: () => api.storage.list(),
  });
  const storages = storagesQuery.data?.items ?? [];

  const [form, setForm] = useState<StorageFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CloudStorage | null>(null);
  const [deleting, setDeleting] = useState(false);

  const editing = Boolean(form?.id);
  const kindMeta = useMemo(
    () => KIND_META[form?.type ?? "minio"],
    [form?.type],
  );

  function startCreate() {
    setForm({ ...EMPTY_FORM });
    setFormError(null);
  }

  function startEdit(storage: CloudStorage) {
    setForm({
      ...EMPTY_FORM,
      id: storage.id,
      name: storage.name,
      type: storage.type as StorageKind,
      endpoint: storage.endpoint,
      bucket: storage.bucket,
      rootPath: storage.rootPath,
      publicBaseUrl: storage.publicBaseUrl,
    });
    setFormError(null);
  }

  function patchForm(patch: Partial<StorageFormState>) {
    setForm((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  async function handleSave() {
    if (!form || saving) return;
    setFormError(null);
    const name = form.name.trim();
    const endpoint = form.endpoint.trim();
    if (!name) {
      setFormError(t("profile.storages.error.nameRequired"));
      return;
    }
    if (!endpoint) {
      setFormError(t("profile.storages.error.endpointRequired"));
      return;
    }
    if (form.type === "minio" && !form.bucket.trim()) {
      setFormError(t("profile.storages.error.bucketRequired"));
      return;
    }
    if (!editing && form.type === "openlist" && !form.token.trim() && (!form.username.trim() || !form.password)) {
      setFormError(t("profile.storages.error.openlistAuthRequired"));
      return;
    }
    if (!editing && isMediaServerKind(form.type) && !form.token.trim() && (!form.username.trim() || !form.password)) {
      setFormError(t("profile.storages.error.mediaServerAuthRequired"));
      return;
    }
    if (!editing && isFnosKind(form.type) && (!form.username.trim() || !form.password)) {
      setFormError(t("profile.storages.error.fnosAuthRequired"));
      return;
    }
    const pathless = isPathlessKind(form.type);
    const body: CloudStorageCreateRequest = {
      name,
      type: form.type,
      endpoint,
      ...(pathless
        ? {}
        : {
            rootPath: form.rootPath.trim(),
            publicBaseUrl: form.publicBaseUrl.trim() || undefined,
          }),
    };
    if (form.type === "minio") {
      body.bucket = form.bucket.trim();
      if (form.accessKey.trim()) body.accessKey = form.accessKey.trim();
      if (form.secretKey.trim()) body.secretKey = form.secretKey.trim();
      if (form.region.trim()) body.region = form.region.trim();
    } else if (form.type === "webdav") {
      if (form.username.trim()) body.username = form.username.trim();
      if (form.password) body.password = form.password;
    } else if (isFnosKind(form.type)) {
      if (form.username.trim()) body.username = form.username.trim();
      if (form.password) body.password = form.password;
    } else {
      if (form.token.trim()) body.token = form.token.trim();
      if (form.username.trim()) body.username = form.username.trim();
      if (form.password) body.password = form.password;
    }

    setSaving(true);
    try {
      const saved = editing && form.id
        ? await api.storage.update(form.id, body)
        : await api.storage.create(body);
      await queryClient.invalidateQueries({ queryKey: ["storages"] });
      setForm(null);
      if (saved.status === "valid") {
        toast(t("profile.storages.saveSuccess"), "success");
      } else {
        toast(
          saved.statusMessage
            ? t("profile.storages.saveFailedWithMessage", { message: saved.statusMessage })
            : t("profile.storages.saveFailed"),
          "error",
        );
      }
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(storage: CloudStorage) {
    if (testingId) return;
    setTestingId(storage.id);
    try {
      const updated = await api.storage.test(storage.id);
      queryClient.setQueryData<{ items: CloudStorage[] }>(["storages"], (prev) =>
        prev
          ? {
              items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
            }
          : prev,
      );
      if (updated.status === "valid") {
        toast(t("profile.storages.testSuccess"), "success");
      } else {
        toast(
          updated.statusMessage || t("profile.storages.testFailed"),
          "error",
        );
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.storage.remove(deleteTarget.id);
      await queryClient.invalidateQueries({ queryKey: ["storages"] });
      if (form?.id === deleteTarget.id) setForm(null);
      toast(t("profile.storages.deleteDone"), "success");
      setDeleteTarget(null);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4" data-stf-storages>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-xl text-[11px] leading-relaxed text-muted-foreground/85">
          {t("profile.storages.hint")}
        </p>
        {!form && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-8 shrink-0 gap-1.5"
            onClick={startCreate}
          >
            <Plus className="h-3.5 w-3.5" />
            {t("profile.storages.add")}
          </Button>
        )}
      </div>

      {form && (
        <div
          className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-primary/[0.04] p-4"
          data-stf-storage-form
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <kindMeta.icon className="h-4 w-4 text-primary" />
              {t(editing ? "profile.storages.editTitle" : "profile.storages.addTitle")}
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label={t("common.cancel")}
              disabled={saving}
              onClick={() => setForm(null)}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>{t("profile.storages.type")}</Label>
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {STORAGE_KINDS.map((kind) => {
                const meta = KIND_META[kind];
                const active = form.type === kind;
                const Icon = meta.icon;
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={active}
                    disabled={saving}
                    onClick={() =>
                      patchForm({
                        type: kind,
                        // Clear kind-specific non-secret fields when switching.
                        bucket: kind === "minio" ? form.bucket : "",
                        token:
                          kind === "openlist" || isMediaServerKind(kind)
                            ? form.token
                            : "",
                        rootPath: isPathlessKind(kind) ? "" : form.rootPath,
                        publicBaseUrl:
                          kind === "minio" || isPathlessKind(kind)
                            ? ""
                            : form.publicBaseUrl,
                      })
                    }
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-default disabled:opacity-60",
                      active
                        ? "border-primary/60 bg-primary/15 text-primary"
                        : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold">
                        {t(meta.labelKey)}
                      </span>
                      <span className="block truncate text-[10px] opacity-75">
                        {t(meta.descKey)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="storage-name">{t("profile.storages.name")}</Label>
              <Input
                id="storage-name"
                value={form.name}
                onChange={(e) => patchForm({ name: e.target.value })}
                placeholder={t("profile.storages.namePlaceholder")}
                maxLength={80}
                disabled={saving}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="storage-endpoint">
                {t(
                  form.type === "minio"
                    ? "profile.storages.endpointMinio"
                    : isFnosKind(form.type)
                      ? "profile.storages.endpointFnos"
                      : isMediaServerKind(form.type)
                        ? "profile.storages.endpointMedia"
                        : "profile.storages.endpointUrl",
                )}
              </Label>
              <Input
                id="storage-endpoint"
                value={form.endpoint}
                onChange={(e) => patchForm({ endpoint: e.target.value })}
                placeholder={
                  form.type === "minio"
                    ? "http://192.168.1.10:9000"
                    : form.type === "webdav"
                      ? "https://nas.example.com/dav"
                      : isFnosKind(form.type)
                        ? t("profile.storages.endpointFnosPlaceholder")
                        : isMediaServerKind(form.type)
                          ? "http://192.168.1.10:8096"
                          : "https://openlist.example.com"
                }
                maxLength={2048}
                inputMode="url"
                disabled={saving}
              />
              {isFnosKind(form.type) && (
                <p className="text-[10px] leading-relaxed text-muted-foreground/75">
                  {t("profile.storages.endpointFnosHint")}
                </p>
              )}
            </div>
          </div>

          {form.type === "minio" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-bucket">{t("profile.storages.bucket")}</Label>
                <Input
                  id="storage-bucket"
                  value={form.bucket}
                  onChange={(e) => patchForm({ bucket: e.target.value })}
                  placeholder={t("profile.storages.bucketPlaceholder")}
                  maxLength={255}
                  disabled={saving}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-region">{t("profile.storages.region")}</Label>
                <Input
                  id="storage-region"
                  value={form.region}
                  onChange={(e) => patchForm({ region: e.target.value })}
                  placeholder={t("profile.storages.optional")}
                  maxLength={64}
                  disabled={saving}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-access-key">{t("profile.storages.accessKey")}</Label>
                <Input
                  id="storage-access-key"
                  value={form.accessKey}
                  onChange={(e) => patchForm({ accessKey: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.accessKeyPlaceholder")
                  }
                  autoComplete="off"
                  maxLength={256}
                  disabled={saving}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-secret-key">{t("profile.storages.secretKey")}</Label>
                <Input
                  id="storage-secret-key"
                  type="password"
                  value={form.secretKey}
                  onChange={(e) => patchForm({ secretKey: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.secretKeyPlaceholder")
                  }
                  autoComplete="off"
                  maxLength={256}
                  disabled={saving}
                />
              </div>
            </div>
          )}

          {form.type === "webdav" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-username">{t("profile.storages.username")}</Label>
                <Input
                  id="storage-username"
                  value={form.username}
                  onChange={(e) => patchForm({ username: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.usernamePlaceholder")
                  }
                  autoComplete="off"
                  maxLength={256}
                  disabled={saving}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-password">{t("profile.storages.password")}</Label>
                <Input
                  id="storage-password"
                  type="password"
                  value={form.password}
                  onChange={(e) => patchForm({ password: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.passwordPlaceholder")
                  }
                  autoComplete="new-password"
                  maxLength={256}
                  disabled={saving}
                />
              </div>
            </div>
          )}

          {form.type === "openlist" && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-token">{t("profile.storages.token")}</Label>
                <Input
                  id="storage-token"
                  type="password"
                  value={form.token}
                  onChange={(e) => patchForm({ token: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.tokenPlaceholder")
                  }
                  autoComplete="off"
                  maxLength={2048}
                  disabled={saving}
                />
                <p className="text-[10px] leading-relaxed text-muted-foreground/75">
                  {t("profile.storages.tokenHint")}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-openlist-username">
                    {t("profile.storages.username")}
                  </Label>
                  <Input
                    id="storage-openlist-username"
                    value={form.username}
                    onChange={(e) => patchForm({ username: e.target.value })}
                    placeholder={
                      editing ? t("profile.storages.secretKeep") : t("profile.storages.usernamePlaceholder")
                    }
                    autoComplete="off"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-openlist-password">
                    {t("profile.storages.password")}
                  </Label>
                  <Input
                    id="storage-openlist-password"
                    type="password"
                    value={form.password}
                    onChange={(e) => patchForm({ password: e.target.value })}
                    placeholder={
                      editing ? t("profile.storages.secretKeep") : t("profile.storages.passwordPlaceholder")
                    }
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
              </div>
            </div>
          )}

          {isFnosKind(form.type) && (
            <div className="flex flex-col gap-3" data-stf-fnos-auth>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-fnos-username">{t("profile.storages.username")}</Label>
                  <Input
                    id="storage-fnos-username"
                    value={form.username}
                    onChange={(e) => patchForm({ username: e.target.value })}
                    placeholder={
                      editing
                        ? t("profile.storages.secretKeep")
                        : t("profile.storages.fnosUsernamePlaceholder")
                    }
                    autoComplete="off"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-fnos-password">{t("profile.storages.password")}</Label>
                  <Input
                    id="storage-fnos-password"
                    type="password"
                    value={form.password}
                    onChange={(e) => patchForm({ password: e.target.value })}
                    placeholder={
                      editing
                        ? t("profile.storages.secretKeep")
                        : t("profile.storages.fnosPasswordPlaceholder")
                    }
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
              </div>
              <p className="text-[10px] leading-relaxed text-muted-foreground/75">
                {t("profile.storages.fnosAuthHint")}
              </p>
            </div>
          )}

          {isMediaServerKind(form.type) && (
            <div className="flex flex-col gap-3" data-stf-mediaserver-auth>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-media-token">{t("profile.storages.mediaApiKey")}</Label>
                <Input
                  id="storage-media-token"
                  type="password"
                  value={form.token}
                  onChange={(e) => patchForm({ token: e.target.value })}
                  placeholder={
                    editing ? t("profile.storages.secretKeep") : t("profile.storages.mediaApiKeyPlaceholder")
                  }
                  autoComplete="off"
                  maxLength={2048}
                  disabled={saving}
                />
                <p className="text-[10px] leading-relaxed text-muted-foreground/75">
                  {t("profile.storages.mediaTokenHint")}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-media-username">{t("profile.storages.username")}</Label>
                  <Input
                    id="storage-media-username"
                    value={form.username}
                    onChange={(e) => patchForm({ username: e.target.value })}
                    placeholder={
                      editing ? t("profile.storages.secretKeep") : t("profile.storages.mediaUsernamePlaceholder")
                    }
                    autoComplete="off"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="storage-media-password">{t("profile.storages.password")}</Label>
                  <Input
                    id="storage-media-password"
                    type="password"
                    value={form.password}
                    onChange={(e) => patchForm({ password: e.target.value })}
                    placeholder={
                      editing ? t("profile.storages.secretKeep") : t("profile.storages.passwordPlaceholder")
                    }
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={saving}
                  />
                </div>
              </div>
            </div>
          )}

          {!isPathlessKind(form.type) && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="storage-root">{t("profile.storages.rootPath")}</Label>
              <Input
                id="storage-root"
                value={form.rootPath}
                onChange={(e) => patchForm({ rootPath: e.target.value })}
                placeholder={t("profile.storages.rootPathPlaceholder")}
                maxLength={1024}
                disabled={saving}
              />
            </div>
            {form.type !== "minio" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="storage-public">{t("profile.storages.publicBaseUrl")}</Label>
                <Input
                  id="storage-public"
                  value={form.publicBaseUrl}
                  onChange={(e) => patchForm({ publicBaseUrl: e.target.value })}
                  placeholder={t("profile.storages.publicBaseUrlPlaceholder")}
                  maxLength={2048}
                  inputMode="url"
                  disabled={saving}
                />
                <p className="text-[10px] leading-relaxed text-muted-foreground/75">
                  {t("profile.storages.publicBaseUrlHint")}
                </p>
              </div>
            )}
          </div>
          )}

          {formError && (
            <p
              role="alert"
              className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setForm(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {t("profile.storages.save")}
            </Button>
          </div>
        </div>
      )}

      {storagesQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] py-6 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          {t("profile.storages.loading")}
        </div>
      ) : storagesQuery.isError ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center text-xs text-danger-ink">
          <AlertCircle className="h-4 w-4" />
          {storagesQuery.error instanceof ApiError
            ? storagesQuery.error.message
            : t("profile.storages.loadError")}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void storagesQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("profile.storages.retry")}
          </Button>
        </div>
      ) : storages.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-white/12 bg-white/[0.02] px-4 py-8 text-center">
          <HardDrive className="h-6 w-6 text-muted-foreground/60" />
          <p className="text-xs font-medium text-muted-foreground">
            {t("profile.storages.empty")}
          </p>
          <p className="text-[11px] text-muted-foreground/70">
            {t("profile.storages.emptyHint")}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-stf-storage-list>
          {storages.map((storage) => {
            const meta = KIND_META[(storage.type as StorageKind) ?? "minio"] ?? KIND_META.minio;
            const Icon = meta.icon;
            const isTesting = testingId === storage.id;
            return (
              <div
                key={storage.id}
                data-stf-storage={storage.id}
                data-stf-storage-status={storage.status}
                className="flex flex-wrap items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-4 transition-colors hover:border-primary/30"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-primary">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                    <span className="truncate">{storage.name}</span>
                    <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-px text-[9px] font-bold text-primary">
                      {meta.badge}
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-1.5 py-px text-[10px] font-semibold",
                        storage.status === "valid"
                          ? "border border-mint/30 bg-mint/10 text-mint"
                          : storage.status === "invalid"
                            ? "border border-destructive/40 bg-destructive/10 text-danger-ink"
                            : "border border-white/10 bg-white/[0.04] text-muted-foreground",
                      )}
                    >
                      {storage.status === "valid" && <Check className="h-2.5 w-2.5" />}
                      {storage.status === "invalid" && <AlertCircle className="h-2.5 w-2.5" />}
                      {t(statusLabelKey(storage.status))}
                    </span>
                  </p>
                  <p className="mt-1 truncate text-[11px] text-muted-foreground" title={storage.endpoint}>
                    {t(meta.labelKey)}：{storage.endpoint}
                    {storage.bucket ? ` / ${storage.bucket}` : ""}
                    {storage.rootPath ? ` / ${storage.rootPath}` : ""}
                  </p>
                  {storage.statusMessage && storage.status !== "valid" && (
                    <p className="mt-1 text-[11px] leading-relaxed text-danger-ink">
                      {storage.statusMessage}
                    </p>
                  )}
                  {storage.referenceCount > 0 && (
                    <p className="mt-1 text-[10px] text-muted-foreground/80">
                      {t("profile.storages.referenceCount", { count: storage.referenceCount })}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5"
                    disabled={testingId !== null || deleting}
                    onClick={() => void handleTest(storage)}
                  >
                    {isTesting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    {t("profile.storages.test")}
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8"
                    aria-label={t("profile.storages.edit")}
                    title={t("profile.storages.edit")}
                    disabled={Boolean(form) || testingId !== null || deleting}
                    onClick={() => startEdit(storage)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    aria-label={t("profile.storages.delete")}
                    title={t("profile.storages.delete")}
                    disabled={Boolean(form) || testingId !== null || deleting}
                    onClick={() => setDeleteTarget(storage)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title={t("profile.storages.deleteTitle")}
        description={
          deleteTarget
            ? deleteTarget.referenceCount > 0
              ? t("profile.storages.deleteRefDesc", {
                  name: deleteTarget.name,
                  count: deleteTarget.referenceCount,
                })
              : t("profile.storages.deleteDesc", { name: deleteTarget.name })
            : ""
        }
        confirmLabel={t("profile.storages.delete")}
        cancelLabel={t("common.cancel")}
        danger
        pending={deleting}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
