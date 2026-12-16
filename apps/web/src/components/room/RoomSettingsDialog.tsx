import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Globe, Loader2, Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  const [removePassword, setRemovePassword] = useState(false);
  const [tagsInput, setTagsInput] = useState(room.tags.join(" "));
  const [error, setError] = useState<string | null>(null);

  // Re-sync form fields each time the dialog opens with the latest room data.
  useEffect(() => {
    if (!open) return;
    setName(room.name);
    setDescription(room.description);
    setVisibility(room.visibility);
    setMaxMembers(room.maxMembers);
    setPassword("");
    setRemovePassword(false);
    setTagsInput(room.tags.join(" "));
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
      };
      if (room.hasPassword && removePassword) {
        body.password = "";
      } else if (password.trim()) {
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

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    mutation.mutate();
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/45 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl border-[3px] border-ink bg-card p-6 shadow-pop-lg focus:outline-none sm:p-7">
          <div
            aria-hidden
            className="halftone pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-bl-3xl opacity-30"
          />

          <div className="relative flex items-start justify-between gap-3">
            <div>
              <span className="inline-block -rotate-2 rounded-lg border-2 border-ink bg-sky px-2.5 py-1 text-[11px] font-black text-ink shadow-pop-sm">
                {t("rooms.settings.jp")}
              </span>
              <Dialog.Title className="mt-3 text-2xl font-black tracking-tight">
                {t("rooms.settings.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm font-semibold text-muted-foreground">
                {t("rooms.card.owner", { name: room.ownerName })}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="outline" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="relative mt-5 flex flex-col gap-4" noValidate>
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
              <Label>
                <span className="text-primary">✦</span>
                {t("rooms.field.visibility")}
              </Label>
              <div className="grid grid-cols-2 gap-2.5">
                <VisibilityOption
                  active={visibility === "public"}
                  onClick={() => setVisibility("public")}
                  icon={<Globe className="h-4 w-4" />}
                  title={t("rooms.field.visibility.public")}
                  desc={t("rooms.field.visibility.public.desc")}
                  tone="bg-honey"
                />
                <VisibilityOption
                  active={visibility === "private"}
                  onClick={() => setVisibility("private")}
                  icon={<Lock className="h-4 w-4" />}
                  title={t("rooms.field.visibility.private")}
                  desc={t("rooms.field.visibility.private.desc")}
                  tone="bg-sakura"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>
                <span className="text-primary">✦</span>
                {t("rooms.field.maxMembers")}
              </Label>
              <div className="flex flex-wrap gap-1.5">
                {MEMBER_CHOICES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxMembers(n)}
                    aria-pressed={maxMembers === n}
                    className={cn(
                      "h-9 min-w-9 cursor-pointer rounded-xl border-2 px-2 text-sm font-black transition-all duration-150",
                      maxMembers === n
                        ? "border-ink bg-honey text-ink shadow-pop-sm"
                        : "border-ink/15 bg-white text-muted-foreground hover:border-ink/40 hover:text-ink",
                    )}
                  >
                    {n}
                  </button>
                ))}
                <span className="ml-1 self-center text-xs font-bold text-muted-foreground">
                  {t("rooms.field.membersUnit")}
                </span>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="edit-room-password" label={t("rooms.field.password")}>
                <Input
                  id="edit-room-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    room.hasPassword
                      ? t("rooms.settings.passwordKeep")
                      : t("rooms.field.password.placeholder")
                  }
                  maxLength={64}
                  autoComplete="new-password"
                  disabled={removePassword}
                />
              </Field>
              <Field id="edit-room-tags" label={t("rooms.field.tags")}>
                <Input
                  id="edit-room-tags"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder={t("rooms.field.tags.placeholder")}
                />
              </Field>
            </div>

            {room.hasPassword && (
              <label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-black text-ink/80">
                <input
                  type="checkbox"
                  checked={removePassword}
                  onChange={(e) => setRemovePassword(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                {t("rooms.settings.removePassword")}
              </label>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-2xl border-2 border-ink bg-[#ffe4e2] px-4 py-3 text-sm font-bold text-destructive shadow-pop-sm"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="mt-1 flex items-center justify-end gap-2.5">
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

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        <span className="text-primary">✦</span>
        {label}
      </Label>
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
  tone: string;
}

function VisibilityOption({ active, onClick, icon, title, desc, tone }: VisibilityOptionProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex cursor-pointer flex-col gap-1.5 rounded-2xl border-2 p-3 text-left transition-all duration-150",
        active
          ? "border-ink bg-white shadow-pop-sm"
          : "border-ink/15 bg-white/60 hover:border-ink/40",
      )}
    >
      <span className="flex items-center gap-2">
        <span
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-lg border-2 border-ink",
            tone,
          )}
        >
          {icon}
        </span>
        <span className="text-sm font-black">{title}</span>
      </span>
      <span className="text-[10px] font-semibold leading-relaxed text-muted-foreground">
        {desc}
      </span>
    </button>
  );
}
