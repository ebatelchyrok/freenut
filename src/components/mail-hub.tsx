"use client";

import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCloud,
  LuCopy,
  LuInbox,
  LuLink,
  LuMail,
  LuPencil,
  LuPlus,
  LuRefreshCw,
  LuSearch,
  LuServer,
  LuTrash2,
} from "react-icons/lu";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import { ProfileMultiSelect } from "@/components/profile-multi-select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { translateBackendError } from "@/lib/backend-errors";
import {
  emptySource,
  type MailAliasView,
  type MailCreateRequest,
  type MailLetter,
  type MailLinkMode,
  type MailService,
  type MailSource,
  type MailSourceView,
  mailApi,
  type SourceKind,
} from "@/lib/mail";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

/** The profiles whose browser has the FreeNut extension. */
export function mailEligible(profiles: BrowserProfile[]): BrowserProfile[] {
  return profiles.filter(
    (p) => p.browser === "camoufox" || p.browser === "walnut",
  );
}

async function copyText(
  t: (key: string) => string,
  text: string,
): Promise<void> {
  try {
    await writeText(text);
    showSuccessToast(t("mail.copied"), { sound: null });
  } catch (error) {
    showErrorToast(String(error));
  }
}

/** Re-load when the backend says the hub changed (the extension, a scenario). */
export function useMailData() {
  const [aliases, setAliases] = useState<MailAliasView[]>([]);
  const [sources, setSources] = useState<MailSourceView[]>([]);
  const [services, setServices] = useState<MailService[]>([]);

  const load = useCallback(async () => {
    try {
      const [a, s] = await Promise.all([mailApi.aliases(), mailApi.sources()]);
      setAliases(a);
      setSources(s);
    } catch {
      // The panel stays as it was.
    }
  }, []);

  useEffect(() => {
    void load();
    mailApi
      .services()
      .then(setServices)
      .catch(() => {});
    let off: (() => void) | undefined;
    let dead = false;
    listen("mail-changed", () => void load()).then((fn) => {
      if (dead) fn();
      else off = fn;
    });
    return () => {
      dead = true;
      off?.();
    };
  }, [load]);

  return { aliases, sources, services, load };
}

// --- Inbox -----------------------------------------------------------------

export function AliasInboxDialog({
  alias,
  onClose,
}: {
  alias: MailAliasView | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [letters, setLetters] = useState<MailLetter[] | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!alias) return;
    setLoading(true);
    try {
      setLetters(await mailApi.inbox(alias.id));
    } catch (error) {
      setLetters([]);
      showErrorToast(translateBackendError(t, error));
    } finally {
      setLoading(false);
    }
  }, [alias, t]);

  useEffect(() => {
    setLetters(null);
    if (alias) void load();
  }, [alias, load]);

  return (
    <Dialog open={alias !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[80vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("mail.inbox.title")}</DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {alias?.address}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-2 overflow-auto">
          {letters === null || loading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t("mail.inbox.loading")}
            </p>
          ) : letters.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t("mail.inbox.empty")}
            </p>
          ) : (
            letters.map((l) => (
              <div key={l.id} className="rounded-lg border p-3">
                <p className="truncate text-sm font-medium">
                  {l.subject || t("mail.inbox.noSubject")}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {l.from}
                </p>
                {l.text && (
                  <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">
                    {l.text}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {l.code && (
                    <Button
                      size="sm"
                      variant="soft"
                      className="h-7 gap-1.5 font-mono text-xs"
                      onClick={() => void copyText(t, l.code)}
                    >
                      <LuCopy className="size-3.5" />
                      {l.code}
                    </Button>
                  )}
                  {l.link && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => void copyText(t, l.link)}
                    >
                      <LuLink className="size-3.5" />
                      {t("mail.inbox.copyLink")}
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            className="gap-1.5"
            disabled={loading}
            onClick={() => void load()}
          >
            <LuRefreshCw className={cn("size-4", loading && "animate-spin")} />
            {t("mail.inbox.refresh")}
          </Button>
          <Button onClick={onClose}>{t("common.buttons.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- New aliases -----------------------------------------------------------

type CreateKind = "hme" | "plus" | "temp" | "manual";

function AliasCreateDialog({
  isOpen,
  onClose,
  onDone,
  sources,
  services,
  profiles,
  presetProfiles,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
  sources: MailSourceView[];
  services: MailService[];
  profiles: BrowserProfile[];
  presetProfiles?: string[];
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<CreateKind>("temp");
  const [sourceId, setSourceId] = useState("");
  const [service, setService] = useState("mail.tm");
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [count, setCount] = useState("1");
  const [linked, setLinked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const hmeSources = sources.filter(
    (s) => s.kind === "icloud" && s.has_icloud_cookies,
  );
  const plusSources = sources;
  const pool = kind === "hme" ? hmeSources : plusSources;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on open only
  useEffect(() => {
    if (!isOpen) return;
    setLabel("");
    setAddress("");
    setCount("1");
    setLinked(new Set(presetProfiles ?? []));
    setKind(hmeSources.length > 0 ? "hme" : "temp");
  }, [isOpen]);

  useEffect(() => {
    if (!pool.some((s) => s.id === sourceId)) setSourceId(pool[0]?.id ?? "");
  }, [pool, sourceId]);

  const needsSource = kind === "hme" || kind === "plus";
  const canSubmit =
    !busy &&
    (kind === "temp" ||
      (kind === "manual" && address.includes("@")) ||
      (needsSource && sourceId !== ""));

  const run = async () => {
    setBusy(true);
    try {
      const profile_ids = [...linked];
      if (kind === "manual") {
        await mailApi.saveAlias({
          id: "",
          address,
          kind: sourceId ? "plus" : "manual",
          source_id: sourceId,
          label,
          profile_ids,
          active: true,
        });
      } else {
        const request: MailCreateRequest = {
          kind,
          source_id: needsSource ? sourceId : undefined,
          service: kind === "temp" ? service : undefined,
          label,
          profile_ids,
          count: Math.max(1, Math.min(50, Number.parseInt(count, 10) || 1)),
        };
        await mailApi.create(request);
      }
      showSuccessToast(t("mail.created"));
      onDone();
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  const kinds: CreateKind[] = ["hme", "plus", "temp", "manual"];

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-auto">
        <DialogHeader>
          <DialogTitle>{t("mail.create.title")}</DialogTitle>
          <DialogDescription>{t("mail.create.description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label>{t("mail.create.kind")}</Label>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as CreateKind)}
            >
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`mail.kinds.${k}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t(`mail.create.hints.${kind}`)}
            </p>
          </div>

          {kind === "temp" && (
            <div className="grid gap-1.5">
              <Label>{t("mail.create.service")}</Label>
              <Select value={service} onValueChange={setService}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {services.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {(needsSource || kind === "manual") && (
            <div className="grid gap-1.5">
              <Label>{t("mail.create.source")}</Label>
              {pool.length === 0 && needsSource ? (
                <p className="text-xs text-destructive">
                  {t(
                    kind === "hme"
                      ? "mail.create.noIcloud"
                      : "mail.create.noSource",
                  )}
                </p>
              ) : (
                <Select
                  value={sourceId || "none"}
                  onValueChange={(v) => setSourceId(v === "none" ? "" : v)}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {kind === "manual" && (
                      <SelectItem value="none">
                        {t("mail.create.noReading")}
                      </SelectItem>
                    )}
                    {pool.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          {kind === "manual" && (
            <div className="grid gap-1.5">
              <Label>{t("mail.fields.address")}</Label>
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="name@example.com"
              />
            </div>
          )}

          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <div className="grid gap-1.5">
              <Label>{t("mail.fields.label")}</Label>
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("mail.fields.labelPlaceholder")}
              />
            </div>
            {kind !== "manual" && (
              <div className="grid gap-1.5">
                <Label>{t("mail.create.count")}</Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label>{t("mail.create.linkProfiles")}</Label>
            <ProfileMultiSelect
              profiles={profiles}
              selected={linked}
              onChange={setLinked}
              idPrefix="mail-create"
              listClassName="max-h-40"
              emptyText={t("accounts.noProfiles")}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button disabled={!canSubmit} onClick={() => void run()}>
            {busy ? t("mail.create.working") : t("mail.create.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Link / edit -----------------------------------------------------------

function AliasLinkDialog({
  ids,
  onClose,
  onDone,
  profiles,
}: {
  ids: string[] | null;
  onClose: () => void;
  onDone: () => void;
  profiles: BrowserProfile[];
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<MailLinkMode>("add");

  useEffect(() => {
    if (ids) {
      setSelected(new Set());
      setMode("add");
    }
  }, [ids]);

  const run = async () => {
    if (!ids) return;
    try {
      await mailApi.link(ids, [...selected], mode);
      showSuccessToast(t("mail.link.done"));
      onDone();
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  return (
    <Dialog open={ids !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t("mail.link.title", { count: ids?.length ?? 0 })}
          </DialogTitle>
          <DialogDescription>{t("mail.link.description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Select
            value={mode}
            onValueChange={(v) => setMode(v as MailLinkMode)}
          >
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["add", "replace", "unlink"] as const).map((m) => (
                <SelectItem key={m} value={m}>
                  {t(`mail.link.modes.${m}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ProfileMultiSelect
            profiles={profiles}
            selected={selected}
            onChange={setSelected}
            idPrefix="mail-link"
            emptyText={t("accounts.noProfiles")}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button
            disabled={mode !== "replace" && selected.size === 0}
            onClick={() => void run()}
          >
            {t("common.buttons.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AliasEditDialog({
  alias,
  onClose,
  onDone,
}: {
  alias: MailAliasView | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [active, setActive] = useState(true);

  useEffect(() => {
    if (alias) {
      setLabel(alias.label);
      setNote(alias.note);
      setActive(alias.active);
    }
  }, [alias]);

  const run = async () => {
    if (!alias) return;
    try {
      await mailApi.saveAlias({
        id: alias.id,
        label,
        note,
        active,
        source_id: alias.source_id,
        profile_ids: alias.profile_ids,
      });
      onDone();
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  return (
    <Dialog open={alias !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("mail.edit.title")}</DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {alias?.address}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label>{t("mail.fields.label")}</Label>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t("mail.fields.note")}</Label>
            <Textarea
              value={note}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="mail-alias-active"
              checked={active}
              onCheckedChange={(v) => setActive(v === true)}
            />
            <Label htmlFor="mail-alias-active">{t("mail.fields.active")}</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button onClick={() => void run()}>{t("common.buttons.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Sources ---------------------------------------------------------------

function SourceEditDialog({
  source,
  onClose,
  onDone,
}: {
  source: MailSource | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<MailSource>(emptySource());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (source) setForm(source);
  }, [source]);

  const set = <K extends keyof MailSource>(key: K, value: MailSource[K]) =>
    setForm((cur) => ({ ...cur, [key]: value }));

  const changeKind = (kind: SourceKind) =>
    setForm((cur) => ({
      ...cur,
      kind,
      imap_host:
        kind === "icloud"
          ? "imap.mail.me.com"
          : cur.imap_host === "imap.mail.me.com"
            ? ""
            : cur.imap_host,
    }));

  const save = async (test: boolean) => {
    setBusy(true);
    try {
      const saved = await mailApi.saveSource(form);
      if (test) {
        const result = await mailApi.testSource(saved.id);
        const lines: string[] = [];
        if (result.imap_messages !== null)
          lines.push(t("mail.sources.testImapOk", { n: result.imap_messages }));
        if (result.imap_error) lines.push(result.imap_error);
        if (result.hme_addresses !== null)
          lines.push(t("mail.sources.testHmeOk", { n: result.hme_addresses }));
        if (result.hme_error) lines.push(result.hme_error);
        if (lines.length === 0) lines.push(t("mail.sources.testNothing"));
        const bad = Boolean(result.imap_error || result.hme_error);
        (bad ? showErrorToast : showSuccessToast)(lines.join(" · "));
      } else {
        showSuccessToast(t("mail.sources.saved"));
      }
      onDone();
      if (!test) onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  const editing = form.id !== "";

  return (
    <Dialog open={source !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-auto">
        <DialogHeader>
          <DialogTitle>
            {editing ? t("mail.sources.edit") : t("mail.sources.add")}
          </DialogTitle>
          <DialogDescription>{t("mail.sources.description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label>{t("mail.sources.type")}</Label>
              <Select
                value={form.kind}
                onValueChange={(v) => changeKind(v as SourceKind)}
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="icloud">iCloud</SelectItem>
                  <SelectItem value="imap">IMAP</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>{t("mail.fields.name")}</Label>
              <Input
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>
              {form.kind === "icloud"
                ? t("mail.sources.appleId")
                : t("mail.fields.address")}
            </Label>
            <Input
              value={form.address}
              onChange={(e) => set("address", e.target.value)}
              placeholder="name@icloud.com"
            />
          </div>
          {form.kind === "imap" && (
            <div className="grid grid-cols-[1fr_6rem_1fr] gap-2">
              <div className="grid gap-1.5">
                <Label>{t("mail.sources.host")}</Label>
                <Input
                  value={form.imap_host}
                  onChange={(e) => set("imap_host", e.target.value)}
                  placeholder="imap.example.com"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>{t("mail.sources.port")}</Label>
                <Input
                  type="number"
                  value={form.imap_port}
                  onChange={(e) =>
                    set("imap_port", Number.parseInt(e.target.value, 10) || 993)
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label>{t("mail.sources.user")}</Label>
                <Input
                  value={form.imap_user}
                  onChange={(e) => set("imap_user", e.target.value)}
                />
              </div>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label>
              {form.kind === "icloud"
                ? t("mail.sources.appPassword")
                : t("mail.sources.password")}
            </Label>
            <Input
              type="password"
              autoComplete="off"
              value={form.imap_password}
              onChange={(e) => set("imap_password", e.target.value)}
              placeholder={editing ? t("mail.sources.keepSecret") : ""}
            />
            {form.kind === "icloud" && (
              <p className="text-xs text-muted-foreground">
                {t("mail.sources.appPasswordHint")}
              </p>
            )}
          </div>
          {form.kind === "icloud" && (
            <div className="grid gap-1.5">
              <Label>{t("mail.sources.cookies")}</Label>
              <Textarea
                rows={3}
                className="font-mono text-xs"
                value={form.icloud_cookies}
                onChange={(e) => set("icloud_cookies", e.target.value)}
                placeholder={editing ? t("mail.sources.keepSecret") : ""}
              />
              <p className="text-xs text-muted-foreground">
                {t("mail.sources.cookiesHint")}
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button
            variant="soft"
            disabled={busy}
            onClick={() => void save(true)}
          >
            {t("mail.sources.saveAndTest")}
          </Button>
          <Button disabled={busy} onClick={() => void save(false)}>
            {t("common.buttons.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SourcesList({
  sources,
  onEdit,
  onDelete,
  onImport,
}: {
  sources: MailSourceView[];
  onEdit: (s: MailSourceView) => void;
  onDelete: (s: MailSourceView) => void;
  onImport: (s: MailSourceView) => void;
}) {
  const { t } = useTranslation();
  if (sources.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        {t("mail.sources.empty")}
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      {sources.map((s) => (
        <div
          key={s.id}
          className="flex items-center gap-3 rounded-lg border px-3 py-2"
        >
          {s.kind === "icloud" ? (
            <LuCloud className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <LuServer className="size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{s.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {[
                s.address,
                s.has_imap_password ? t("mail.sources.readOk") : null,
                s.has_icloud_cookies ? t("mail.sources.hmeOk") : null,
                t("mail.sources.aliasCount", { count: s.alias_count }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          {s.kind === "icloud" && s.has_icloud_cookies && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1.5 text-xs"
              onClick={() => onImport(s)}
            >
              <LuRefreshCw className="size-3.5" />
              {t("mail.sources.importHme")}
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={t("common.buttons.edit")}
            onClick={() => onEdit(s)}
          >
            <LuPencil className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={t("common.buttons.delete")}
            onClick={() => onDelete(s)}
          >
            <LuTrash2 className="size-4" />
          </Button>
        </div>
      ))}
    </div>
  );
}

// --- The hub ---------------------------------------------------------------

export function MailHubDialog({
  isOpen,
  onClose,
  profiles,
}: {
  isOpen: boolean;
  onClose: () => void;
  profiles: BrowserProfile[];
}) {
  const { t } = useTranslation();
  const { aliases, sources, services, load } = useMailData();
  const eligible = useMemo(() => mailEligible(profiles), [profiles]);
  const names = useMemo(
    () => new Map(profiles.map((p) => [p.id, p.name])),
    [profiles],
  );
  const [tab, setTab] = useState<"aliases" | "sources">("aliases");
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [inbox, setInbox] = useState<MailAliasView | null>(null);
  const [linking, setLinking] = useState<string[] | null>(null);
  const [editing, setEditing] = useState<MailAliasView | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [switchOff, setSwitchOff] = useState(false);
  const [editingSource, setEditingSource] = useState<MailSource | null>(null);
  const [deletingSource, setDeletingSource] = useState<MailSourceView | null>(
    null,
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return aliases.filter((a) => {
      if (kindFilter !== "all" && a.kind !== kindFilter) return false;
      if (!q) return true;
      const linked = a.profile_ids
        .map((id) => names.get(id) ?? "")
        .join(" ")
        .toLowerCase();
      return (
        a.address.toLowerCase().includes(q) ||
        a.label.toLowerCase().includes(q) ||
        a.note.toLowerCase().includes(q) ||
        linked.includes(q)
      );
    });
  }, [aliases, query, kindFilter, names]);

  const allSelected =
    visible.length > 0 && visible.every((a) => selected.has(a.id));

  const openEditSource = async (view: MailSourceView) => {
    setEditingSource({
      ...emptySource(view.kind),
      id: view.id,
      name: view.name,
      address: view.address,
      imap_host: view.imap_host,
      imap_port: view.imap_port,
      imap_user: view.imap_user,
    });
  };

  const importHme = async (view: MailSourceView) => {
    try {
      const added = await mailApi.importHme(view.id);
      showSuccessToast(t("mail.sources.imported", { count: added }));
      void load();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const removeAliases = async (remote: boolean) => {
    if (!deleting) return;
    try {
      await mailApi.deleteAliases(deleting, remote);
      setDeleting(null);
      setSelected(new Set());
      void load();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const hasHme = aliases.some(
    (a) => a.kind === "hme" && deleting?.includes(a.id),
  );

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="flex max-h-[85vh] max-w-[min(72rem,calc(100%-4rem))] flex-col">
          <DialogHeader>
            <DialogTitle>{t("mail.title")}</DialogTitle>
            <DialogDescription>{t("mail.description")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg bg-foreground/5 p-0.5">
              {(["aliases", "sources"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={cn(
                    "cursor-pointer rounded-md px-3 py-1 text-xs font-medium",
                    tab === k
                      ? "bg-background shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {k === "aliases"
                    ? t("mail.tabs.aliases", { count: aliases.length })
                    : t("mail.tabs.sources", { count: sources.length })}
                </button>
              ))}
            </div>
            {tab === "aliases" && (
              <>
                <div className="relative min-w-48 flex-1">
                  <LuSearch className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                  <Input
                    className="h-9 pl-8"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("mail.search")}
                  />
                </div>
                <Select value={kindFilter} onValueChange={setKindFilter}>
                  <SelectTrigger className="h-9 w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("mail.kinds.all")}</SelectItem>
                    {(["hme", "plus", "temp", "manual"] as const).map((k) => (
                      <SelectItem key={k} value={k}>
                        {t(`mail.kinds.${k}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selected.size > 0 && (
                  <>
                    <Button
                      size="sm"
                      variant="soft"
                      className="gap-1.5"
                      onClick={() => setLinking([...selected])}
                    >
                      <LuLink className="size-4" />
                      {t("mail.linkSelected", { count: selected.size })}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="gap-1.5 text-destructive"
                      onClick={() => setDeleting([...selected])}
                    >
                      <LuTrash2 className="size-4" />
                      {t("common.buttons.delete")}
                    </Button>
                  </>
                )}
                <Button
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setCreating(true)}
                >
                  <LuPlus className="size-4" />
                  {t("mail.create.open")}
                </Button>
              </>
            )}
            {tab === "sources" && (
              <Button
                size="sm"
                className="ml-auto gap-1.5"
                onClick={() => setEditingSource(emptySource())}
              >
                <LuPlus className="size-4" />
                {t("mail.sources.add")}
              </Button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {tab === "sources" ? (
              <SourcesList
                sources={sources}
                onEdit={(s) => void openEditSource(s)}
                onDelete={setDeletingSource}
                onImport={(s) => void importHme(s)}
              />
            ) : aliases.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-12 text-center">
                <LuMail className="size-8 text-muted-foreground" />
                <p className="text-sm font-medium">{t("mail.emptyTitle")}</p>
                <p className="max-w-md text-xs text-muted-foreground">
                  {t("mail.emptyHint")}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-background">
                    <tr className="border-b text-xs text-muted-foreground">
                      <th className="w-8 px-2 py-2">
                        <Checkbox
                          aria-label={t("automation.run.selectAll")}
                          checked={allSelected}
                          onCheckedChange={(v) =>
                            setSelected((cur) => {
                              const next = new Set(cur);
                              for (const a of visible) {
                                if (v === true) next.add(a.id);
                                else next.delete(a.id);
                              }
                              return next;
                            })
                          }
                        />
                      </th>
                      <th className="px-2 py-2 text-left font-medium">
                        {t("mail.fields.address")}
                      </th>
                      <th className="px-2 py-2 text-left font-medium">
                        {t("mail.fields.type")}
                      </th>
                      <th className="px-2 py-2 text-left font-medium">
                        {t("mail.fields.label")}
                      </th>
                      <th className="px-2 py-2 text-left font-medium">
                        {t("accounts.columns.profiles")}
                      </th>
                      <th className="w-40 px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((a) => {
                      const linked = a.profile_ids
                        .map((id) => names.get(id))
                        .filter((n): n is string => !!n);
                      return (
                        <tr
                          key={a.id}
                          className={cn(
                            "border-b last:border-b-0 hover:bg-accent/40",
                            selected.has(a.id) && "bg-accent/60",
                            !a.active && "opacity-60",
                          )}
                        >
                          <td className="px-2 py-1.5">
                            <Checkbox
                              aria-label={a.address}
                              checked={selected.has(a.id)}
                              onCheckedChange={(v) =>
                                setSelected((cur) => {
                                  const next = new Set(cur);
                                  if (v === true) next.add(a.id);
                                  else next.delete(a.id);
                                  return next;
                                })
                              }
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <button
                              type="button"
                              className="flex cursor-pointer items-center gap-1.5 font-mono text-xs hover:underline"
                              title={t("mail.copy")}
                              onClick={() => void copyText(t, a.address)}
                            >
                              {a.address}
                              <LuCopy className="size-3 opacity-50" />
                            </button>
                          </td>
                          <td className="px-2 py-1.5 text-xs text-muted-foreground">
                            {t(`mail.kinds.${a.kind}`)}
                            {a.kind === "temp" && a.service
                              ? ` · ${a.service}`
                              : ""}
                          </td>
                          <td className="max-w-48 truncate px-2 py-1.5 text-xs">
                            {a.label}
                          </td>
                          <td className="max-w-56 truncate px-2 py-1.5 text-xs text-muted-foreground">
                            {linked.length > 0
                              ? linked.join(", ")
                              : t("accounts.notLinked")}
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="flex justify-end gap-0.5">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                disabled={!a.readable}
                                title={
                                  a.readable
                                    ? t("mail.inbox.open")
                                    : t("mail.inbox.unreadable")
                                }
                                aria-label={t("mail.inbox.open")}
                                onClick={() => setInbox(a)}
                              >
                                <LuInbox className="size-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                title={t("mail.link.open")}
                                aria-label={t("mail.link.open")}
                                onClick={() => setLinking([a.id])}
                              >
                                <LuLink className="size-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                aria-label={t("common.buttons.edit")}
                                onClick={() => setEditing(a)}
                              >
                                <LuPencil className="size-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                aria-label={t("common.buttons.delete")}
                                onClick={() => setDeleting([a.id])}
                              >
                                <LuTrash2 className="size-4" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AliasCreateDialog
        isOpen={creating}
        onClose={() => setCreating(false)}
        onDone={() => void load()}
        sources={sources}
        services={services}
        profiles={eligible}
      />
      <AliasInboxDialog alias={inbox} onClose={() => setInbox(null)} />
      <AliasLinkDialog
        ids={linking}
        onClose={() => setLinking(null)}
        onDone={() => void load()}
        profiles={eligible}
      />
      <AliasEditDialog
        alias={editing}
        onClose={() => setEditing(null)}
        onDone={() => void load()}
      />
      <SourceEditDialog
        source={editingSource}
        onClose={() => setEditingSource(null)}
        onDone={() => void load()}
      />
      <Dialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("mail.deleteTitle", { count: deleting?.length ?? 0 })}
            </DialogTitle>
            <DialogDescription>{t("mail.deleteDescription")}</DialogDescription>
          </DialogHeader>
          {hasHme && (
            <div className="flex items-start gap-2">
              <Checkbox
                id="mail-switch-off"
                checked={switchOff}
                onCheckedChange={(v) => setSwitchOff(v === true)}
              />
              <Label htmlFor="mail-switch-off" className="text-sm leading-snug">
                {t("mail.deleteAndSwitchOff")}
              </Label>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("common.buttons.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void removeAliases(hasHme && switchOff)}
            >
              {t("common.buttons.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DeleteConfirmationDialog
        isOpen={deletingSource !== null}
        onClose={() => setDeletingSource(null)}
        onConfirm={async () => {
          if (!deletingSource) return;
          try {
            await mailApi.deleteSource(deletingSource.id);
            setDeletingSource(null);
            void load();
          } catch (error) {
            showErrorToast(translateBackendError(t, error));
          }
        }}
        title={t("mail.sources.deleteTitle")}
        description={t("mail.sources.deleteDescription")}
      />
    </>
  );
}

// --- A profile's own aliases ----------------------------------------------

/** The aliases linked to one profile: copy, read the inbox, make a new one. */
export function ProfileAliases({
  profileId,
  profiles,
}: {
  profileId: string;
  profiles: BrowserProfile[];
}) {
  const { t } = useTranslation();
  const { aliases, sources, services, load } = useMailData();
  const [creating, setCreating] = useState(false);
  const [inbox, setInbox] = useState<MailAliasView | null>(null);
  const own = aliases.filter((a) => a.profile_ids.includes(profileId));

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-muted-foreground">
          {t("mail.profile.title")}
        </p>
        <Button
          size="sm"
          variant="ghost"
          className="h-6 gap-1 px-2 text-xs"
          onClick={() => setCreating(true)}
        >
          <LuPlus className="size-3.5" />
          {t("mail.profile.new")}
        </Button>
      </div>
      {own.length === 0 && (
        <p className="rounded-lg bg-foreground/4 px-3 py-2 text-xs text-muted-foreground">
          {t("mail.profile.empty")}
        </p>
      )}
      {own.map((a) => (
        <div
          key={a.id}
          className="flex items-center gap-2 rounded-lg bg-foreground/4 px-3 py-2"
        >
          <LuMail className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-xs">{a.address}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {[t(`mail.kinds.${a.kind}`), a.label].filter(Boolean).join(" · ")}
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            title={t("mail.copy")}
            onClick={() => void copyText(t, a.address)}
          >
            <LuCheck className="hidden" />
            {t("mail.copyShort")}
          </Button>
          {a.readable && (
            <Button
              size="sm"
              variant="soft"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setInbox(a)}
            >
              <LuInbox className="size-3.5" />
              {t("mail.inbox.open")}
            </Button>
          )}
        </div>
      ))}
      <AliasCreateDialog
        isOpen={creating}
        onClose={() => setCreating(false)}
        onDone={() => void load()}
        sources={sources}
        services={services}
        profiles={mailEligible(profiles)}
        presetProfiles={[profileId]}
      />
      <AliasInboxDialog alias={inbox} onClose={() => setInbox(null)} />
    </div>
  );
}
