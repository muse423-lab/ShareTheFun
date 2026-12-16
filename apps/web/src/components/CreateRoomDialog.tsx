import { useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle, Globe, Loader2, Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { api, ApiError, type RoomVisibility } from "@/lib/api";
import { cn } from "@/lib/utils";

interface CreateRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (code: string) => void;
}

const MEMBER_CHOICES = [2, 3, 4, 5, 6, 7, 8];

export function CreateRoomDialog({ open, onOpenChange, onCreated }: CreateRoomDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<RoomVisibility>("private");
  const [maxMembers, setMaxMembers] = useState(8);
  const [password, setPassword] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName("");
    setDescription("");
    setVisibility("private");
    setMaxMembers(8);
    setPassword("");
    setTagsInput("");
    setError(null);
  }

  const mutation = useMutation({
    mutationFn: () => {
      const tags = tagsInput
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5);
      return api.rooms.create({
        name: name.trim(),
        description: description.trim(),
        visibility,
        maxMembers,
        password: password.trim() ? password : null,
        tags,
      });
    },
    onSuccess: (detail) => {
      reset();
      onCreated(detail.room.code);
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    },
  });

  function handleOpenChange(next: boolean) {
    if (mutation.isPending) return;
    if (!next) reset();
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
              <span className="inline-block -rotate-2 rounded-lg border-2 border-ink bg-sakura px-2.5 py-1 text-[11px] font-black text-ink shadow-pop-sm">
                {t("rooms.create.jp")}
              </span>
              <Dialog.Title className="mt-3 text-2xl font-black tracking-tight">
                {t("rooms.create.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm font-semibold text-muted-foreground">
                {t("home.card.my.desc")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="outline" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="relative mt-5 flex flex-col gap-4" noValidate>
            <Field id="room-name" label={t("rooms.field.name")}>
              <Input
                id="room-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("rooms.field.name.placeholder")}
                maxLength={40}
                required
                autoFocus
              />
            </Field>

            <Field id="room-description" label={t("rooms.field.description")}>
              <Input
                id="room-description"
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
              <Field id="room-password" label={t("rooms.field.password")}>
                <Input
                  id="room-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("rooms.field.password.placeholder")}
                  maxLength={64}
                  autoComplete="new-password"
                />
              </Field>
              <Field id="room-tags" label={t("rooms.field.tags")}>
                <Input
                  id="room-tags"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder={t("rooms.field.tags.placeholder")}
                />
              </Field>
            </div>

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
                    {t("rooms.create.submitting")}
                  </>
                ) : (
                  t("rooms.create.submit")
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
