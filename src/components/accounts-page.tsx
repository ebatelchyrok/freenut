"use client";

import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCookie,
  LuCopy,
  LuDownload,
  LuEllipsis,
  LuEye,
  LuEyeOff,
  LuFileUp,
  LuInbox,
  LuKeyRound,
  LuLink,
  LuMail,
  LuPencil,
  LuPlus,
  LuPuzzle,
  LuSearch,
  LuTrash2,
} from "react-icons/lu";
import {
  AutofillButton,
  EmailPicker,
  LoginGenerator,
  PasswordGenerator,
  PasswordMeter,
  SeedField,
} from "@/components/account-generators";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import {
  MailHubDialog,
  mailEligible,
  useMailData,
} from "@/components/mail-hub";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import type { Persona } from "@/lib/account-generators";
import {
  type Account,
  type AccountCode,
  type AccountView,
  accountsApi,
  CAPTURE_MODES,
  CAPTURED_TAG,
  type CaptureMode,
  emptyAccount,
  FORMAT_PRESETS,
  formatFields,
  guessImport,
  importLineCount,
  type LinkMode,
  previewImport,
  STATUS_PRESETS,
  siteHost,
} from "@/lib/accounts";
import { translateBackendError } from "@/lib/backend-errors";
import {
  NEW_ACCOUNT_EVENT,
  PROFILE_CREATED_EVENT,
  requestNewProfile,
  takePendingAccount,
} from "@/lib/pending-account";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

const SEPARATORS = ["auto", ":", ";", "|", ",", "tab"] as const;

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

async function copy(text: string, done: string) {
  try {
    await writeText(text);
    showSuccessToast(done, { sound: null });
  } catch (error) {
    showErrorToast(String(error));
  }
}

function statusTone(status: string): string {
  switch (status.toLowerCase()) {
    case "active":
      return "bg-success/15 text-success-text";
    case "banned":
      return "bg-destructive/15 text-destructive-text";
    case "warming":
    case "check":
      return "bg-warning/15 text-warning-text";
    default:
      return "bg-foreground/5 text-muted-foreground";
  }
}

// --- Edit dialog ---------------------------------------------------------

function AccountEditDialog({
  account,
  onClose,
  onSaved,
  profiles,
  usedEmails,
  onOpenMailHub,
  knownTags,
}: {
  account: Account | null;
  onClose: () => void;
  onSaved: () => void;
  profiles: BrowserProfile[];
  /** E-mails of the other accounts; free hub addresses skip them. */
  usedEmails: string[];
  /** Tags of other accounts, most used first. */
  knownTags?: string[];
  onOpenMailHub: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Account>(emptyAccount());
  const [showPassword, setShowPassword] = useState(false);
  const [showSeed, setShowSeed] = useState(false);
  const [persona, setPersona] = useState<Persona | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mail = useMailData();

  useEffect(() => {
    if (account) {
      setDraft({ ...emptyAccount(), ...structuredClone(account) });
      setShowPassword(!account.id);
      setShowSeed(!account.seed);
      setPersona(null);
    }
  }, [account]);

  useEffect(() => {
    const key = draft.totp.trim();
    if (!key) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    void accountsApi
      .totpPreview(key)
      .then((code) => !cancelled && setPreview(code.code))
      .catch(() => !cancelled && setPreview(""));
    return () => {
      cancelled = true;
    };
  }, [draft.totp]);

  const set = <K extends keyof Account>(key: K, value: Account[K]) =>
    setDraft((cur) => ({ ...cur, [key]: value }));
  // "New profile" below: the profile it creates joins this account.
  useEffect(() => {
    const join = (event: Event) => {
      const id = (event as CustomEvent<{ profileId?: string }>).detail
        ?.profileId;
      if (!id) return;
      setDraft((cur) =>
        cur.profile_ids.includes(id)
          ? cur
          : { ...cur, profile_ids: [...cur.profile_ids, id] },
      );
    };
    window.addEventListener(PROFILE_CREATED_EVENT, join);
    return () => window.removeEventListener(PROFILE_CREATED_EVENT, join);
  }, []);

  // `next` keeps the dialog open for the next account of the same series.
  const save = async (next = false) => {
    setSaving(true);
    const tags = draft.tags.map((tag) => tag.trim()).filter(Boolean);
    try {
      await accountsApi.save({ ...draft, tags });
      onSaved();
      if (next) {
        setDraft({
          ...emptyAccount(),
          site: draft.site,
          tags,
          status: draft.status,
          in_extension: draft.in_extension,
        });
        showSuccessToast(t("accounts.edit.savedNext"));
      } else {
        onClose();
      }
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setSaving(false);
    }
  };

  const field = (
    key: "label" | "site" | "login" | "email" | "email_password" | "phone",
    opts: {
      mono?: boolean;
      placeholder?: string;
      type?: string;
      extra?: ReactNode;
    } = {},
  ) => (
    <div className="grid gap-1">
      <Label htmlFor={`acc-${key}`} className="text-xs text-muted-foreground">
        {t(`accounts.fields.${key}`)}
      </Label>
      <div className="flex gap-1.5">
        <Input
          id={`acc-${key}`}
          type={opts.type}
          autoComplete="off"
          className={cn("h-8 text-sm", opts.mono && "font-mono")}
          placeholder={opts.placeholder}
          value={draft[key]}
          onChange={(e) => set(key, e.target.value)}
        />
        {opts.extra}
      </div>
    </div>
  );

  const selectedProfiles = useMemo(
    () => new Set(draft.profile_ids),
    [draft.profile_ids],
  );

  return (
    <Dialog open={account !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[88vh] max-w-2xl flex-col"
        onKeyDown={(event) => {
          // Ctrl/Cmd+Enter saves from any field, without reaching for the mouse.
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
            return;
          if (
            saving ||
            (!draft.login.trim() && !draft.email.trim() && !draft.phone.trim())
          ) {
            return;
          }
          event.preventDefault();
          void save(event.shiftKey);
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {draft.id
              ? t("accounts.edit.titleEdit")
              : t("accounts.edit.titleNew")}
          </DialogTitle>
          <DialogDescription>
            {t("accounts.edit.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 grid min-h-0 flex-1 gap-4 overflow-y-auto px-1">
          <div className="grid gap-3 sm:grid-cols-2">
            {field("site", { placeholder: "facebook.com" })}
            {field("label", {
              placeholder: t("accounts.edit.labelPlaceholder"),
            })}
            {field("login", {
              mono: true,
              extra: (
                <LoginGenerator
                  persona={persona}
                  onPersona={setPersona}
                  onPick={(nickname) => set("login", nickname)}
                  update={setDraft}
                />
              ),
            })}
            <div className="grid gap-1">
              <Label
                htmlFor="acc-password"
                className="text-xs text-muted-foreground"
              >
                {t("accounts.fields.password")}
              </Label>
              <div className="flex gap-1.5">
                <Input
                  id="acc-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  className="h-8 font-mono text-sm"
                  value={draft.password}
                  onChange={(e) => set("password", e.target.value)}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="soft"
                  className="size-8 shrink-0"
                  title={
                    showPassword
                      ? t("accounts.edit.hidePassword")
                      : t("accounts.edit.showPassword")
                  }
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <LuEyeOff /> : <LuEye />}
                </Button>
                <PasswordGenerator
                  onPick={(password) => {
                    set("password", password);
                    setShowPassword(true);
                  }}
                />
              </div>
              <PasswordMeter password={draft.password} />
            </div>
            {field("email", {
              mono: true,
              extra: (
                <EmailPicker
                  account={draft}
                  usedEmails={usedEmails}
                  mail={mail}
                  onPick={(email) => set("email", email)}
                  onOpenHub={onOpenMailHub}
                />
              ),
            })}
            {field("email_password", { mono: true, type: "password" })}
            {field("phone", { mono: true })}
            <div className="grid gap-1">
              <Label
                htmlFor="acc-totp"
                className="text-xs text-muted-foreground"
              >
                {t("accounts.fields.totp")}
              </Label>
              <Input
                id="acc-totp"
                autoComplete="off"
                className="h-8 font-mono text-sm"
                placeholder="JBSWY3DPEHPK3PXP / otpauth://…"
                value={draft.totp}
                onChange={(e) => set("totp", e.target.value)}
              />
              {preview !== null && (
                <span
                  className={cn(
                    "text-xs",
                    preview ? "text-muted-foreground" : "text-destructive-text",
                  )}
                >
                  {preview
                    ? t("accounts.edit.totpNow", { code: preview })
                    : t("accounts.edit.totpInvalid")}
                </span>
              )}
            </div>
          </div>
          <SeedField
            value={draft.seed}
            onChange={(seed) => set("seed", seed)}
            shown={showSeed}
            onShownChange={setShowSeed}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.fields.status")}
              </Label>
              <div className="flex flex-wrap gap-1">
                {STATUS_PRESETS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => set("status", draft.status === s ? "" : s)}
                    className={cn(
                      "cursor-pointer rounded-full border px-2 py-0.5 text-xs",
                      draft.status === s
                        ? "border-primary bg-primary/10"
                        : "text-muted-foreground hover:bg-accent",
                    )}
                  >
                    {t(`accounts.statuses.${s}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1">
              <Label
                htmlFor="acc-tags"
                className="text-xs text-muted-foreground"
              >
                {t("accounts.fields.tags")}
              </Label>
              <Input
                id="acc-tags"
                className="h-8 text-sm"
                placeholder="ads, farm-1"
                value={draft.tags.join(", ")}
                onChange={(e) =>
                  set(
                    "tags",
                    e.target.value.split(",").map((x) => x.trimStart()),
                  )
                }
              />
              {(knownTags ?? []).some((tag) => !draft.tags.includes(tag)) && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {(knownTags ?? [])
                    .filter((tag) => !draft.tags.includes(tag))
                    .slice(0, 12)
                    .map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() =>
                          set("tags", [
                            ...draft.tags.map((x) => x.trim()).filter(Boolean),
                            tag,
                          ])
                        }
                      >
                        + {tag}
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
          <div className="grid gap-1">
            <Label
              htmlFor="acc-cookies"
              className="text-xs text-muted-foreground"
            >
              {t("accounts.fields.cookies")}
            </Label>
            <Textarea
              id="acc-cookies"
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={t("accounts.edit.cookiesPlaceholder")}
              value={draft.cookies}
              onChange={(e) => set("cookies", e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label
              htmlFor="acc-notes"
              className="text-xs text-muted-foreground"
            >
              {t("accounts.fields.notes")}
            </Label>
            <Textarea
              id="acc-notes"
              rows={2}
              className="text-sm"
              value={draft.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.edit.profiles", {
                  count: draft.profile_ids.length,
                })}
              </Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-xs"
                onClick={() =>
                  requestNewProfile(
                    draft.label.trim() ||
                      draft.login.trim() ||
                      draft.email.trim(),
                  )
                }
              >
                <LuPlus className="size-3.5" />
                {t("accounts.edit.newProfile")}
              </Button>
            </div>
            <ProfileMultiSelect
              profiles={profiles}
              selected={selectedProfiles}
              onChange={(next) => set("profile_ids", [...next])}
              idPrefix="acc-edit"
              listClassName="max-h-36"
              emptyText={t("accounts.noProfiles")}
            />
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id="acc-ext"
              checked={draft.in_extension}
              onCheckedChange={(v) => set("in_extension", v === true)}
            />
            <Label htmlFor="acc-ext" className="grid cursor-pointer gap-0.5">
              <span className="text-sm font-normal">
                {t("accounts.edit.inExtension")}
              </span>
              <span className="text-xs font-normal text-muted-foreground">
                {t("accounts.edit.inExtensionHint")}
              </span>
            </Label>
          </div>
        </div>
        <DialogFooter>
          <AutofillButton
            draft={draft}
            update={setDraft}
            persona={persona}
            onPersona={setPersona}
            mail={mail}
            onFilled={() => setShowPassword(true)}
          />
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button
            disabled={
              saving ||
              (!draft.login.trim() &&
                !draft.email.trim() &&
                !draft.phone.trim())
            }
            variant="outline"
            onClick={() => void save(true)}
            title="Ctrl+Shift+Enter"
          >
            {t("accounts.edit.saveNext")}
          </Button>
          <Button
            disabled={
              saving ||
              (!draft.login.trim() &&
                !draft.email.trim() &&
                !draft.phone.trim())
            }
            onClick={() => void save()}
            title="Ctrl+Enter"
          >
            {t("common.buttons.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Import dialog -------------------------------------------------------

function AccountsImportDialog({
  isOpen,
  onClose,
  onDone,
  profiles,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDone: () => void;
  profiles: BrowserProfile[];
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [format, setFormat] = useState(FORMAT_PRESETS[0]);
  const [separator, setSeparator] = useState<string>("auto");
  // Until the person picks them, the field order and separator follow
  // what the pasted lines look like.
  const [formatTouched, setFormatTouched] = useState(false);
  const [separatorTouched, setSeparatorTouched] = useState(false);
  const [site, setSite] = useState("");
  const [tags, setTags] = useState("");
  const [updateExisting, setUpdateExisting] = useState(false);
  const [link, setLink] = useState(false);
  const [linkTo, setLinkTo] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const count = importLineCount(text);
  const guess = useMemo(
    () => guessImport(text, separatorTouched ? separator : "auto"),
    [text, separator, separatorTouched],
  );
  useEffect(() => {
    if (!guess) return;
    if (!formatTouched) setFormat(guess.format);
    if (!separatorTouched) setSeparator(guess.separator);
  }, [guess, formatTouched, separatorTouched]);
  const preview = previewImport(
    text,
    format,
    separator === "auto" ? "" : separator,
  );
  const fields = formatFields(format).filter((f) => f !== "skip");
  // Profiles get the accounts in the order they are listed.
  const orderedProfiles = profiles.filter((p) => linkTo.has(p.id));

  const loadFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Text", extensions: ["txt", "csv", "tsv"] }],
      });
      if (!picked || typeof picked !== "string") return;
      setText(await readTextFile(picked));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      const result = await accountsApi.import({
        text,
        format,
        separator: separator === "auto" ? "" : separator,
        site,
        tags: tags
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        profileIds: link ? orderedProfiles.map((p) => p.id) : [],
        updateExisting,
      });
      showSuccessToast(
        t("accounts.import.done", {
          added: result.added,
          updated: result.updated,
          skipped: result.skipped,
        }),
        {
          description: result.errors.slice(0, 3).join("\n") || undefined,
        },
      );
      onDone();
      setText("");
      setFormatTouched(false);
      setSeparatorTouched(false);
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>{t("accounts.import.title")}</DialogTitle>
          <DialogDescription>
            {t("accounts.import.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-1 grid min-h-0 flex-1 gap-4 overflow-y-auto px-1">
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="acc-import-text">
                {t("accounts.import.lines", { count })}
              </Label>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 gap-1.5 text-xs"
                onClick={() => void loadFile()}
              >
                <LuFileUp className="size-3.5" />
                {t("accounts.import.fromFile")}
              </Button>
            </div>
            <Textarea
              id="acc-import-text"
              rows={6}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={
                "user1@mail.com:Passw0rd:JBSWY3DPEHPK3PXP\nuser2@mail.com:Secret2:KRSXG5CTMVRXEZLU"
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.import.format")}
                {!formatTouched && guess && (
                  <span className="ml-1.5 text-success-text">
                    · {t("accounts.import.guessed")}
                  </span>
                )}
              </Label>
              <div className="flex gap-1.5">
                <Input
                  className="h-8 font-mono text-xs"
                  value={format}
                  onChange={(e) => {
                    setFormatTouched(true);
                    setFormat(e.target.value);
                  }}
                />
                <Select
                  value=""
                  onValueChange={(v) => {
                    if (!v) return;
                    setFormatTouched(true);
                    setFormat(v);
                  }}
                >
                  <SelectTrigger className="h-8 w-28 text-xs">
                    <SelectValue placeholder={t("accounts.import.presets")} />
                  </SelectTrigger>
                  <SelectContent>
                    {FORMAT_PRESETS.map((f) => (
                      <SelectItem
                        key={f}
                        value={f}
                        className="font-mono text-xs"
                      >
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {formatTouched && guess && guess.format !== format && (
                <button
                  type="button"
                  className="w-fit cursor-pointer text-left text-xs text-primary underline-offset-2 hover:underline"
                  onClick={() => setFormat(guess.format)}
                >
                  {t("accounts.import.guessApply", { format: guess.format })}
                </button>
              )}
              <p className="text-xs text-muted-foreground">
                {t("accounts.import.formatHint", {
                  fields:
                    "login, password, email, email_password, phone, totp (2fa), site, label, notes, cookies, user_agent (ua), token, skip",
                })}
              </p>
            </div>
            <div className="grid content-start gap-1">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.import.separator")}
              </Label>
              <Select
                value={separator}
                onValueChange={(v) => {
                  setSeparatorTouched(true);
                  setSeparator(v);
                }}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEPARATORS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s === "auto"
                        ? t("accounts.import.auto")
                        : s === "tab"
                          ? "Tab"
                          : s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {preview.length > 0 && (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/40">
                    {fields.map((f) => (
                      <th key={f} className="px-2 py-1 text-left font-medium">
                        {t(`accounts.fields.${f}`, { defaultValue: f })}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.map((row, i) => (
                    <tr key={i} className="border-b last:border-b-0">
                      {fields.map((f) => (
                        <td
                          key={f}
                          className="max-w-40 truncate px-2 py-1 font-mono"
                        >
                          {f.includes("password") && row[f]
                            ? "••••••"
                            : (row[f] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.import.site")}
              </Label>
              <Input
                className="h-8 text-sm"
                placeholder="facebook.com"
                value={site}
                onChange={(e) => setSite(e.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs text-muted-foreground">
                {t("accounts.fields.tags")}
              </Label>
              <Input
                className="h-8 text-sm"
                placeholder="batch-1"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="acc-import-update"
              checked={updateExisting}
              onCheckedChange={(v) => setUpdateExisting(v === true)}
            />
            <Label
              htmlFor="acc-import-update"
              className="cursor-pointer text-sm font-normal"
            >
              {t("accounts.import.updateExisting")}
            </Label>
          </div>
          <div className="grid gap-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="acc-import-link"
                checked={link}
                onCheckedChange={(v) => setLink(v === true)}
              />
              <Label
                htmlFor="acc-import-link"
                className="cursor-pointer text-sm font-normal"
              >
                {t("accounts.import.linkPairs")}
              </Label>
            </div>
            {link && (
              <>
                <ProfileMultiSelect
                  profiles={profiles}
                  selected={linkTo}
                  onChange={setLinkTo}
                  idPrefix="acc-import"
                  listClassName="max-h-36"
                  emptyText={t("accounts.noProfiles")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("accounts.import.linkHint", {
                    accounts: count,
                    profiles: orderedProfiles.length,
                  })}
                </p>
              </>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button disabled={busy || count === 0} onClick={() => void run()}>
            {t("accounts.import.run", { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Link dialog ---------------------------------------------------------

function AccountsLinkDialog({
  accountIds,
  onClose,
  onDone,
  profiles,
}: {
  accountIds: string[] | null;
  onClose: () => void;
  onDone: () => void;
  profiles: BrowserProfile[];
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<LinkMode>("all");

  useEffect(() => {
    if (accountIds) {
      setSelected(new Set());
      setMode(accountIds.length > 1 ? "pair" : "all");
    }
  }, [accountIds]);

  const run = async () => {
    if (!accountIds) return;
    try {
      const ordered = profiles
        .filter((p) => selected.has(p.id))
        .map((p) => p.id);
      await accountsApi.link(accountIds, ordered, mode);
      showSuccessToast(t("accounts.link.done"));
      onDone();
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  return (
    <Dialog open={accountIds !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t("accounts.link.title", { count: accountIds?.length ?? 0 })}
          </DialogTitle>
          <DialogDescription>
            {t("accounts.link.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Select value={mode} onValueChange={(v) => setMode(v as LinkMode)}>
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["all", "pair", "unlink"] as const).map((m) => (
                <SelectItem key={m} value={m}>
                  {t(`accounts.link.modes.${m}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ProfileMultiSelect
            profiles={profiles}
            selected={selected}
            onChange={setSelected}
            idPrefix="acc-link"
            emptyText={t("accounts.noProfiles")}
          />
          {mode === "pair" && (
            <p className="text-xs text-muted-foreground">
              {t("accounts.link.pairHint", {
                accounts: accountIds?.length ?? 0,
                profiles: selected.size,
              })}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button disabled={selected.size === 0} onClick={() => void run()}>
            {t("common.buttons.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Export dialog -------------------------------------------------------

function AccountsExportDialog({
  ids,
  onClose,
}: {
  ids: string[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [format, setFormat] = useState(
    "login:password:email:email_password:totp",
  );
  const [separator, setSeparator] = useState(":");

  const produce = async () =>
    accountsApi.export(
      ids ?? [],
      format,
      separator === "tab" ? "\t" : separator,
    );

  return (
    <Dialog open={ids !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {ids?.length
              ? t("accounts.export.title", { count: ids.length })
              : t("accounts.export.titleAll")}
          </DialogTitle>
          <DialogDescription>
            {t("accounts.export.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">
              {t("accounts.import.format")}
            </Label>
            <Input
              className="h-8 font-mono text-xs"
              value={format}
              onChange={(e) => setFormat(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">
              {t("accounts.import.separator")}
            </Label>
            <Select value={separator} onValueChange={setSeparator}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEPARATORS.filter((s) => s !== "auto").map((s) => (
                  <SelectItem key={s} value={s}>
                    {s === "tab" ? "Tab" : s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="soft"
            onClick={async () => {
              try {
                await copy(await produce(), t("accounts.export.copied"));
                onClose();
              } catch (error) {
                showErrorToast(translateBackendError(t, error));
              }
            }}
          >
            <LuCopy />
            {t("accounts.export.copy")}
          </Button>
          <Button
            onClick={async () => {
              try {
                const text = await produce();
                const path = await saveDialog({
                  defaultPath: "accounts.txt",
                  filters: [{ name: "Text", extensions: ["txt", "csv"] }],
                });
                if (!path) return;
                await writeTextFile(path, text);
                showSuccessToast(t("accounts.export.saved"));
                onClose();
              } catch (error) {
                showErrorToast(translateBackendError(t, error));
              }
            }}
          >
            <LuDownload />
            {t("accounts.export.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Page ----------------------------------------------------------------

interface AccountsPageProps {
  isOpen: boolean;
  onClose: () => void;
  subPage?: boolean;
  profiles: BrowserProfile[];
}

/**
 * Accounts manager (AdsPower "platform accounts" / Dolphin account fields):
 * logins, passwords, 2FA, e-mails and cookies linked to profiles. Linked
 * profiles get them in the FreeNut extension and in scenarios as
 * {{account.*}}.
 */
export function AccountsPage({
  isOpen,
  onClose,
  subPage,
  profiles,
}: AccountsPageProps) {
  const { t } = useTranslation();
  const now = useNow();
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  // Tags of all accounts, most used first, offered as one-click chips.
  const knownTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const account of accounts) {
      for (const tag of account.tags) {
        const clean = tag.trim();
        if (clean) counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag)
      .slice(0, 30);
  }, [accounts]);
  const [codes, setCodes] = useState<Record<string, AccountCode>>({});
  const [query, setQuery] = useState("");
  const [siteFilter, setSiteFilter] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Account | null>(null);
  const editingId = editing?.id;
  const usedEmails = useMemo(
    () =>
      accounts
        .filter((a) => a.id !== editingId)
        .map((a) => a.email)
        .filter(Boolean),
    [accounts, editingId],
  );
  const [importOpen, setImportOpen] = useState(false);
  const [linking, setLinking] = useState<string[] | null>(null);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [captureMode, setCaptureMode] = useState<CaptureMode | null>(null);
  const [capturedOnly, setCapturedOnly] = useState(false);
  const [mailOpen, setMailOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    accountsApi
      .getSettings()
      .then((s) => setCaptureMode(s.capture))
      .catch(() => setCaptureMode("auto"));
  }, [isOpen]);

  const changeCaptureMode = async (mode: CaptureMode) => {
    const previous = captureMode;
    setCaptureMode(mode);
    try {
      await accountsApi.setSettings({ capture: mode });
      showSuccessToast(t(`accounts.capture.modes.${mode}.toast`));
    } catch (error) {
      setCaptureMode(previous);
      showErrorToast(translateBackendError(t, error));
    }
  };

  const profileNames = useMemo(
    () => new Map(profiles.map((p) => [p.id, p.name])),
    [profiles],
  );

  const load = useCallback(async () => {
    try {
      const list = await accountsApi.list();
      setAccounts(list);
      setSelected(
        (cur) =>
          new Set([...cur].filter((id) => list.some((a) => a.id === id))),
      );
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  }, [t]);

  const loadCodes = useCallback(async () => {
    try {
      const list = await accountsApi.codes();
      setCodes(Object.fromEntries(list.map((c) => [c.id, c])));
    } catch {
      setCodes({});
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void load();
    void loadCodes();
    // Logins the browser extension saves show up at once.
    const unlisten = listen("accounts-changed", () => {
      void load();
      void loadCodes();
    });
    return () => {
      void unlisten.then((off) => off()).catch(() => undefined);
    };
  }, [isOpen, load, loadCodes]);

  // Fetch new codes as soon as one runs out.
  const nextExpiry = useMemo(() => {
    const values = Object.values(codes).map((c) => c.valid_until);
    return values.length ? Math.min(...values) : null;
  }, [codes]);
  useEffect(() => {
    if (isOpen && nextExpiry !== null && now >= nextExpiry) void loadCodes();
  }, [isOpen, now, nextExpiry, loadCodes]);

  const capturedCount = useMemo(
    () => accounts.filter((a) => a.tags.includes(CAPTURED_TAG)).length,
    [accounts],
  );

  const sites = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of accounts) {
      const host = siteHost(a.site) || "—";
      counts.set(host, (counts.get(host) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [accounts]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.filter((a) => {
      if (siteFilter && (siteHost(a.site) || "—") !== siteFilter) return false;
      if (capturedOnly && !a.tags.includes(CAPTURED_TAG)) return false;
      if (!q) return true;
      return [
        a.label,
        a.site,
        a.login,
        a.email,
        a.phone,
        a.notes,
        a.status,
        ...a.tags,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [accounts, query, siteFilter, capturedOnly]);

  const allSelected =
    visible.length > 0 && visible.every((a) => selected.has(a.id));
  const chosen = [...selected];

  // A profile card asked for a new account: open the editor with it linked.
  useEffect(() => {
    if (!isOpen) return;
    const pick = () => {
      const profileId = takePendingAccount();
      if (profileId) {
        setEditing({ ...emptyAccount(), profile_ids: [profileId] });
      }
    };
    pick();
    window.addEventListener(NEW_ACCOUNT_EVENT, pick);
    return () => window.removeEventListener(NEW_ACCOUNT_EVENT, pick);
  }, [isOpen]);

  const openEdit = async (id?: string) => {
    if (!id) {
      setEditing(emptyAccount());
      return;
    }
    try {
      setEditing(await accountsApi.get(id));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const copySecret = async (
    id: string,
    what: "password" | "pair" | "email_password" | "seed",
  ) => {
    try {
      const full = await accountsApi.get(id);
      const text =
        what === "pair"
          ? `${full.login || full.email}:${full.password}`
          : what === "password"
            ? full.password
            : what === "seed"
              ? full.seed
              : full.email_password;
      await copy(text, t("accounts.copied"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const applyCookies = async (id: string) => {
    try {
      const results = await accountsApi.applyCookies(id);
      const ok = results.filter((r) => !r.error);
      const failed = results.filter((r) => r.error);
      if (failed.length === 0) {
        showSuccessToast(
          t("accounts.cookiesApplied", {
            count: ok.length,
            cookies: ok.reduce((n, r) => n + r.written, 0),
          }),
        );
      } else {
        showErrorToast(t("accounts.cookiesFailed", { count: failed.length }), {
          description: failed
            .slice(0, 3)
            .map(
              (r) =>
                `${profileNames.get(r.profile_id) ?? r.profile_id}: ${r.error}`,
            )
            .join("\n"),
        });
      }
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const body = (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <LuSearch className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("accounts.search")}
            className="h-8 pl-8"
          />
        </div>
        {chosen.length > 0 ? (
          <>
            <span className="text-xs text-muted-foreground">
              {t("accounts.selected", { count: chosen.length })}
            </span>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5"
              onClick={() => setLinking(chosen)}
            >
              <LuLink className="size-4" />
              {t("accounts.linkProfiles")}
            </Button>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5"
              onClick={() => setExporting(chosen)}
            >
              <LuDownload className="size-4" />
              {t("common.buttons.export")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5 text-destructive"
              onClick={() => setDeleting(chosen)}
            >
              <LuTrash2 className="size-4" />
              {t("common.buttons.delete")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5"
              onClick={() => setImportOpen(true)}
            >
              <LuFileUp className="size-4" />
              {t("common.buttons.import")}
            </Button>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5"
              disabled={accounts.length === 0}
              onClick={() => setExporting([])}
            >
              <LuDownload className="size-4" />
              {t("common.buttons.export")}
            </Button>
          </>
        )}
        {captureMode && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="soft"
                className="gap-1.5"
                data-slot="accounts-capture-mode"
                title={t("accounts.capture.hint")}
              >
                <LuInbox
                  className={cn(
                    "size-4",
                    captureMode === "off" && "text-muted-foreground",
                  )}
                />
                {t(`accounts.capture.modes.${captureMode}.short`)}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                {t("accounts.capture.hint")}
              </div>
              <DropdownMenuSeparator />
              {CAPTURE_MODES.map((mode) => (
                <DropdownMenuItem
                  key={mode}
                  onSelect={() => void changeCaptureMode(mode)}
                  className="items-start gap-2"
                >
                  <LuCheck
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      captureMode === mode ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm">
                      {t(`accounts.capture.modes.${mode}.title`)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {t(`accounts.capture.modes.${mode}.description`)}
                    </span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          size="sm"
          variant="soft"
          className="gap-1.5"
          data-slot="accounts-mail-hub"
          title={t("mail.description")}
          onClick={() => setMailOpen(true)}
        >
          <LuMail className="size-4" />
          {t("mail.open")}
        </Button>
        <Button size="sm" className="gap-1.5" onClick={() => void openEdit()}>
          <LuPlus className="size-4" />
          {t("accounts.add")}
        </Button>
      </div>

      {(sites.length > 1 || capturedCount > 0) && (
        <div className="flex flex-wrap gap-1">
          {capturedCount > 0 && (
            <button
              type="button"
              onClick={() => setCapturedOnly((cur) => !cur)}
              title={t("accounts.capture.filterHint")}
              className={cn(
                "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs",
                capturedOnly
                  ? "border-primary bg-primary/10"
                  : "text-muted-foreground hover:bg-accent",
              )}
            >
              {t("accounts.capture.filter")}{" "}
              <span className="tabular-nums opacity-60">{capturedCount}</span>
            </button>
          )}
          {sites.map(([host, n]) => (
            <button
              key={host}
              type="button"
              onClick={() =>
                setSiteFilter((cur) => (cur === host ? null : host))
              }
              className={cn(
                "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs",
                siteFilter === host
                  ? "border-primary bg-primary/10"
                  : "text-muted-foreground hover:bg-accent",
              )}
            >
              {host} <span className="tabular-nums opacity-60">{n}</span>
            </button>
          ))}
        </div>
      )}

      {accounts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
          <span className="grid size-12 place-items-center rounded-2xl bg-foreground/5 text-muted-foreground">
            <LuKeyRound className="size-6" />
          </span>
          <p className="text-sm font-medium">{t("accounts.emptyTitle")}</p>
          <p className="max-w-md text-xs text-muted-foreground">
            {t("accounts.emptyHint", { placeholder: "{{account.login}}" })}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              className="gap-1.5"
              onClick={() => void openEdit()}
            >
              <LuPlus className="size-4" />
              {t("accounts.add")}
            </Button>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5"
              onClick={() => setImportOpen(true)}
            >
              <LuFileUp className="size-4" />
              {t("accounts.import.title")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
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
                  {t("accounts.columns.account")}
                </th>
                <th className="px-2 py-2 text-left font-medium">
                  {t("accounts.columns.login")}
                </th>
                <th className="px-2 py-2 text-left font-medium">
                  {t("accounts.columns.password")}
                </th>
                <th className="px-2 py-2 text-left font-medium">
                  {t("accounts.columns.totp")}
                </th>
                <th className="px-2 py-2 text-left font-medium">
                  {t("accounts.columns.profiles")}
                </th>
                <th className="px-2 py-2 text-left font-medium">
                  {t("accounts.columns.status")}
                </th>
                <th className="w-10 px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {visible.map((a) => {
                const code = codes[a.id];
                const left = code ? Math.max(0, code.valid_until - now) : 0;
                const linked = a.profile_ids
                  .map((id) => profileNames.get(id))
                  .filter((n): n is string => !!n);
                return (
                  <tr
                    key={a.id}
                    className={cn(
                      "border-b last:border-b-0 hover:bg-accent/40",
                      selected.has(a.id) && "bg-accent/60",
                    )}
                  >
                    <td className="px-2 py-1.5">
                      <Checkbox
                        aria-label={a.login || a.email}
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
                    <td className="max-w-48 px-2 py-1.5">
                      <button
                        type="button"
                        className="grid min-w-0 cursor-pointer text-left"
                        onClick={() => void openEdit(a.id)}
                      >
                        <span className="truncate font-medium">
                          {a.label || siteHost(a.site) || "—"}
                        </span>
                        {a.label && a.site && (
                          <span className="truncate text-xs text-muted-foreground">
                            {siteHost(a.site)}
                          </span>
                        )}
                      </button>
                    </td>
                    <td className="max-w-56 px-2 py-1.5">
                      <button
                        type="button"
                        className="grid min-w-0 cursor-pointer text-left font-mono text-xs"
                        title={t("accounts.copyLogin")}
                        onClick={() =>
                          void copy(
                            a.login || a.email || a.phone,
                            t("accounts.copied"),
                          )
                        }
                      >
                        <span className="truncate">
                          {a.login || a.email || a.phone}
                        </span>
                        {a.login && a.email && (
                          <span className="truncate text-muted-foreground">
                            {a.email}
                          </span>
                        )}
                      </button>
                    </td>
                    <td className="px-2 py-1.5">
                      {a.has_password ? (
                        <button
                          type="button"
                          className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground"
                          title={t("accounts.copyPassword")}
                          onClick={() => void copySecret(a.id, "password")}
                        >
                          ••••••••
                        </button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {code ? (
                        <button
                          type="button"
                          className="flex cursor-pointer items-center gap-1.5 font-mono text-sm tabular-nums"
                          title={t("accounts.copyCode")}
                          onClick={() =>
                            void copy(code.code, t("accounts.copied"))
                          }
                        >
                          {code.code}
                          <span
                            className={cn(
                              "text-xs",
                              left <= 5
                                ? "text-destructive-text"
                                : "text-muted-foreground",
                            )}
                          >
                            {t("accounts.secondsLeft", { count: left })}
                          </span>
                        </button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="max-w-40 px-2 py-1.5">
                      <button
                        type="button"
                        className="flex min-w-0 cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                        title={linked.join(", ")}
                        onClick={() => setLinking([a.id])}
                      >
                        {a.in_extension && linked.length > 0 && (
                          <LuPuzzle className="size-3 shrink-0" />
                        )}
                        <span className="truncate">
                          {linked.length === 0
                            ? t("accounts.notLinked")
                            : linked.length === 1
                              ? linked[0]
                              : t("accounts.linkedCount", {
                                  count: linked.length,
                                })}
                        </span>
                      </button>
                    </td>
                    <td className="px-2 py-1.5">
                      {a.status && (
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-xs",
                            statusTone(a.status),
                          )}
                        >
                          {t(`accounts.statuses.${a.status}`, {
                            defaultValue: a.status,
                          })}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7"
                            aria-label={t("accounts.actions")}
                          >
                            <LuEllipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <DropdownMenuItem
                            onSelect={() => void openEdit(a.id)}
                          >
                            <LuPencil />
                            {t("common.buttons.edit")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void copySecret(a.id, "pair")}
                          >
                            <LuCopy />
                            {t("accounts.copyPair")}
                          </DropdownMenuItem>
                          {a.has_email_password && (
                            <DropdownMenuItem
                              onSelect={() =>
                                void copySecret(a.id, "email_password")
                              }
                            >
                              <LuCopy />
                              {t("accounts.copyEmailPassword")}
                            </DropdownMenuItem>
                          )}
                          {a.has_seed && (
                            <DropdownMenuItem
                              onSelect={() => void copySecret(a.id, "seed")}
                            >
                              <LuCopy />
                              {t("accounts.copySeed")}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => setLinking([a.id])}>
                            <LuLink />
                            {t("accounts.linkProfiles")}
                          </DropdownMenuItem>
                          {a.has_cookies && a.profile_ids.length > 0 && (
                            <DropdownMenuItem
                              onSelect={() => void applyCookies(a.id)}
                            >
                              <LuCookie />
                              {t("accounts.applyCookies")}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive"
                            onSelect={() => setDeleting([a.id])}
                          >
                            <LuTrash2 />
                            {t("common.buttons.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t("accounts.footer", {
          login: "{{account.login}}",
          password: "{{account.password}}",
          totp: "{{totp}}",
        })}
      </p>
    </div>
  );

  const eligible = mailEligible(profiles);

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose} subPage={subPage}>
        <DialogContent className="flex max-h-[85vh] max-w-[min(80rem,calc(100%-4rem))] flex-col">
          {!subPage && (
            <DialogHeader>
              <DialogTitle>{t("accounts.title")}</DialogTitle>
              <DialogDescription>{t("accounts.description")}</DialogDescription>
            </DialogHeader>
          )}
          {subPage && (
            <p className="mb-1 text-sm text-muted-foreground">
              {t("accounts.description")}
            </p>
          )}
          {body}
        </DialogContent>
      </Dialog>

      <MailHubDialog
        isOpen={mailOpen}
        onClose={() => setMailOpen(false)}
        profiles={profiles}
      />
      <AccountEditDialog
        account={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          void load();
          void loadCodes();
        }}
        profiles={eligible}
        usedEmails={usedEmails}
        knownTags={knownTags}
        onOpenMailHub={() => setMailOpen(true)}
      />
      <AccountsImportDialog
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onDone={() => {
          void load();
          void loadCodes();
        }}
        profiles={eligible}
      />
      <AccountsLinkDialog
        accountIds={linking}
        onClose={() => setLinking(null)}
        onDone={() => void load()}
        profiles={eligible}
      />
      <AccountsExportDialog
        ids={exporting}
        onClose={() => setExporting(null)}
      />
      <DeleteConfirmationDialog
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await accountsApi.delete(deleting);
            setDeleting(null);
            void load();
          } catch (error) {
            showErrorToast(translateBackendError(t, error));
          }
        }}
        title={t("accounts.deleteTitle", { count: deleting?.length ?? 0 })}
        description={t("accounts.deleteDescription")}
      />
    </>
  );
}
