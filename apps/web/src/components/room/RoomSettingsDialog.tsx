import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Globe, Loader2, Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemeColorPicker } from "@/components/ui/theme-color-picker";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api, ApiError, type Room, type RoomVisibility, type UpdateRoomRequest } from "@/lib/api";
import { cn } from "@/lib/utils";

const MEMBER_CHOICES = [2, 3, 4, 5, 6, 7, 8];

interface RoomSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: Room;
}

export function RoomSettingsDialog({ open, onOpenChange, room }: RoomSettingsDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [name, setName] = useState(room.name);
  const [description, setDescription] = useState(room.description);
  const [visibility, setVisibility] = useState<RoomVisibility>(room.visibility);
  const [maxMembers, setMaxMembers] = useState(room.maxMembers);
  const [password, setPassword] = useState("");
  const [tagsInput, setTagsInput] = useState(room.tags.join(" "));
  const [themeColor, setThemeColor] = useState(room.themeColor ?? "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(room.name);
    setDescription(room.description);
    setVisibility(room.visibility);
    setMaxMembers(room.maxMembers);
    setPassword("");
    setTagsInput(room.tags.join(" "));
    setThemeColor(room.themeColor ?? "");
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mutation = useMutation({
    mutationFn: () => {
      const body: UpdateRoomRequest = {
        name: name.trim(),
        description: description.trim(),
        visibility,
        maxMembers,
        tags: tagsInput
          .split(/[\s,，]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 5),
        themeColor: themeColor.trim().toLowerCase(),
      };
      if (visibility === "private" && password.trim()) {
        body.password = password;
      }
      return api.rooms.update(room.code, body);
    },
    onSuccess: (detail) => {
      queryClient.setQueryData(["room", room.code], detail);
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      toast(t("rooms.settings.saved"), "success");
      onOpenChange(false);
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    },
  });

  function handleOpenChange(next: boolean) {
    if (mutation.isPending) return;
    onOpenChange(next);
  }

  function chooseVisibility(next: RoomVisibility) {
    setVisibility(next);
    setError(null);
    if (next === "public") setPassword("");
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (visibility === "private" && !room.hasPassword && !password.trim()) {
      setError(t("rooms.error.privatePasswordRequired"));
      return;
    }
    mutation.mutate();
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[80vh] w-[90vw] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden acrylic rounded-2xl focus:outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:w-full max-sm:max-w-none max-sm:max-h-[85vh] max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-xl">
          <div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-4 pt-6">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("rooms.settings.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {t("rooms.card.owner", { name: room.ownerName })}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
            <Field id="edit-room-name" label={t("rooms.field.name")}>
              <Input
                id="edit-room-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("rooms.field.name.placeholder")}
                maxLength={40}
                required
              />
            </Field>

            <Field id="edit-room-description" label={t("rooms.field.description")}>
              <Input
                id="edit-room-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("rooms.field.description.placeholder")}
                maxLength={200}
              />
            </Field>

            <div className="flex flex-col gap-1.5">
              <Label>{t("rooms.field.themeColor")}</Label>
              <ThemeColorPicker
                value={themeColor}
                onChange={setThemeColor}
                disabled={mutation.isPending}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>{t("rooms.field.visibility")}</Label>
              <div className="grid grid-cols-2 gap-2.5">
                <VisibilityOption
                  active={visibility === "public"}
                  onClick={() => chooseVisibility("public")}
                  icon={<Globe className="h-4 w-4" />}
                  title={t("rooms.field.visibility.public")}
                  desc={t("rooms.field.visibility.public.desc")}
                />
                <VisibilityOption
                  active={visibility === "private"}
                  onClick={() => chooseVisibility("private")}
                  icon={<Lock className="h-4 w-4" />}
                  title={t("rooms.field.visibility.private")}
                  desc={t("rooms.field.visibility.private.desc")}
                />
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t(
                  visibility === "public"
                    ? "rooms.password.rulePublic"
                    : "rooms.password.rulePrivate",
                )}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>{t("rooms.field.maxMembers")}</Label>
              <div className="flex flex-wrap gap-1.5">
                {MEMBER_CHOICES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxMembers(n)}
                    aria-pressed={maxMembers === n}
                    className={cn(
                      "h-9 min-w-9 cursor-pointer rounded-lg border px-2 text-sm font-semibold transition-all duration-150",
                      maxMembers === n
                        ? "border-primary/60 bg-primary/20 text-primary"
                        : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                    )}
                  >
                    {n}
                  </button>
                ))}
                <span className="ml-1 self-center text-xs text-muted-foreground">
                  {t("rooms.field.membersUnit")}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-4">
              {visibility === "private" && (
                <Field id="edit-room-password" label={t("rooms.field.password")}>
                  <Input
                    id="edit-room-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      room.hasPassword
                        ? t("rooms.settings.passwordKeep")
                        : t("rooms.field.password.requiredPlaceholder")
                    }
                    maxLength={64}
                    autoComplete="new-password"
                  />
                </Field>
              )}
              <Field id="edit-room-tags" label={t("rooms.field.tags")}>
                <Input
                  id="edit-room-tags"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder={t("rooms.field.tags.placeholder")}
                />
              </Field>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-sm font-medium text-[#ffc3d2]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <span>{error}</span>
              </div>
            )}

            </div>
            <div className="flex shrink-0 items-center justify-end gap-3 border-t border-white/8 px-6 py-4">
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={mutation.isPending}>
                  {t("rooms.create.cancel")}
                </Button>
              </Dialog.Close>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("rooms.settings.submitting")}
                  </>
                ) : (
                  t("rooms.settings.submit")
                )}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({
  id,
  label,
  children,
  className,
}: {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

interface VisibilityOptionProps {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  desc: string;
}

function VisibilityOption({ active, onClick, icon, title, desc }: VisibilityOptionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition-all duration-150",
        active
          ? "border-primary/60 bg-primary/[0.08]"
          : "border-white/10 bg-white/[0.03] hover:border-white/25",
      )}
    >
      <span className="flex items-center gap-2">
        <span
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-lg",
            active ? "bg-primary/20 text-primary" : "bg-white/[0.06] text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <span className="text-sm font-semibold text-foreground">{title}</span>
      </span>
      <span className="text-[11px] leading-relaxed text-muted-foreground">{desc}</span>
    </button>
  );
}
