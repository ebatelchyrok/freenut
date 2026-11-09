"use client";

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCloud,
  LuCopy,
  LuDices,
  LuEye,
  LuEyeOff,
  LuHourglass,
  LuInbox,
  LuLoaderCircle,
  LuMail,
  LuRefreshCw,
  LuScrollText,
  LuSlidersHorizontal,
  LuSprout,
  LuUserRound,
  LuWandSparkles,
} from "react-icons/lu";
import { AliasInboxDialog } from "@/components/mail-hub";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import {
  applyPreset,
  DEFAULT_SYMBOLS,
  estimateEntropy,
  generateNickname,
  generatePassword,
  loadNicknameOptions,
  loadPasswordOptions,
  loadPersonaLocale,
  loadSetting,
  matchingPreset,
  NICKNAME_DIGITS,
  NICKNAME_STYLES,
  type NicknameOptions,
  nicknameSuggestions,
  normalizeNicknameOptions,
  normalizePasswordOptions,
  normalizePersonaLocale,
  PASSWORD_LIMITS,
  PASSWORD_MODES,
  PASSWORD_PRESET_NAMES,
  type PasswordOptions,
  type PasswordStrength,
  PERSONA_LOCALES,
  type Persona,
  type PersonaLocale,
  passwordEntropy,
  personaLine,
  personaPerson,
  saveNicknameOptions,
  savePasswordOptions,
  savePersonaLocale,
  saveSetting,
  secureRandomInt,
  seededRandomInt,
  strengthOf,
  withPersonaLine,
} from "@/lib/account-generators";
import {
  EMAIL_METHOD_KEY,
  type EmailMethod,
  emailMethods,
  emailRequest,
  findAlias,
  freeAliases,
  methodKey,
  normalizeMethodKey,
  preferredMethod,
} from "@/lib/account-mail";
import { type Account, accountsApi } from "@/lib/accounts";
import { translateBackendError } from "@/lib/backend-errors";
import { checkMnemonic, generateMnemonic } from "@/lib/bip39";
import {
  type MailAliasView,
  type MailService,
  type MailSourceView,
  mailApi,
} from "@/lib/mail";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

/** What the account editor knows of the mail hub (`useMailData`). */
export interface MailData {
  aliases: MailAliasView[];
  sources: MailSourceView[];
  services: MailService[];
  load: () => Promise<void>;
}

/** Changes the draft from its latest state. */
export type DraftUpdate = (fill: (current: Account) => Account) => void;

async function copyText(text: string, done: string) {
  try {
    await writeText(text);
    showSuccessToast(done, { sound: null });
  } catch (error) {
    showErrorToast(String(error));
  }
}

const randomSeed = () => secureRandomInt(2 ** 31);

const keepOpen = (event: Event) => event.preventDefault();

// --- Strength ----------------------------------------------------------------

const STRENGTHS: readonly PasswordStrength[] = [
  "weak",
  "fair",
  "strong",
  "excellent",
];

const STRENGTH_TONE: Record<PasswordStrength, string> = {
  weak: "bg-destructive",
  fair: "bg-warning",
  strong: "bg-success",
  excellent: "bg-success",
};

export function StrengthMeter({
  bits,
  className,
}: {
  bits: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const strength = strengthOf(bits);
  const level = STRENGTHS.indexOf(strength);
  return (
    <div
      className={cn("flex items-center gap-2", className)}
      title={t("accounts.gen.bits", { value: Math.round(bits) })}
    >
      <div className="flex flex-1 gap-0.5">
        {STRENGTHS.map((step, i) => (
          <span
            key={step}
            className={cn(
              "h-1 flex-1 rounded-full",
              i <= level ? STRENGTH_TONE[strength] : "bg-foreground/10",
            )}
          />
        ))}
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {t(`accounts.gen.strength.${strength}`)}
      </span>
    </div>
  );
}

/** The meter under a typed or imported password; nothing while empty. */
export function PasswordMeter({ password }: { password: string }) {
  if (!password) return null;
  return <StrengthMeter bits={estimateEntropy(password)} />;
}

// --- Passwords ---------------------------------------------------------------

function OptionCheck({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <Label htmlFor={id} className="cursor-pointer text-xs font-normal">
        {label}
      </Label>
    </div>
  );
}

function RangeRow({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between">
        <Label htmlFor={id} className="text-xs text-muted-foreground">
          {label}
        </Label>
        <span className="font-mono text-xs tabular-nums">{value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full cursor-pointer accent-primary"
      />
    </div>
  );
}

const chip = (active: boolean) =>
  cn(
    "cursor-pointer rounded-full border px-2 py-0.5 text-xs",
    active
      ? "border-primary bg-primary/10"
      : "text-muted-foreground hover:bg-accent",
  );

/**
 * The dice makes a password at once with the remembered settings; the
 * sliders open them: presets, characters, a passphrase or a PIN.
 */
export function PasswordGenerator({
  onPick,
}: {
  onPick: (password: string) => void;
}) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<PasswordOptions>(() =>
    loadPasswordOptions(),
  );
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState("");

  const remember = (next: PasswordOptions) => {
    setOptions(next);
    savePasswordOptions(next);
    setSample(generatePassword(next));
  };
  const update = (patch: Partial<PasswordOptions>) =>
    remember(normalizePasswordOptions({ ...options, ...patch }));
  const preset = matchingPreset(options);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="soft"
        className="h-8 shrink-0 gap-1 px-2"
        title={t("accounts.edit.generatePassword")}
        onClick={() => onPick(generatePassword(options))}
      >
        <LuDices />
        <span className="text-xs">{t("accounts.gen.passwordShort")}</span>
      </Button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setSample(generatePassword(options));
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="soft"
            className="size-8 shrink-0"
            title={t("accounts.gen.passwordSettings")}
          >
            <LuSlidersHorizontal />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="grid w-80 gap-3">
          <div className="flex flex-wrap gap-1">
            {PASSWORD_PRESET_NAMES.map((name) => (
              <button
                key={name}
                type="button"
                className={chip(preset === name)}
                onClick={() => remember(applyPreset(options, name))}
              >
                {t(`accounts.gen.preset.${name}`)}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-0.5 rounded-md bg-foreground/5 p-0.5">
            {PASSWORD_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                className={cn(
                  "cursor-pointer rounded px-2 py-1 text-xs",
                  options.mode === mode
                    ? "bg-background shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => update({ mode })}
              >
                {t(`accounts.gen.mode.${mode}`)}
              </button>
            ))}
          </div>
          {options.mode === "chars" && (
            <>
              <RangeRow
                id="gen-length"
                label={t("accounts.gen.length")}
                value={options.length}
                min={PASSWORD_LIMITS.length[0]}
                max={64}
                onChange={(length) => update({ length })}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <OptionCheck
                  id="gen-lower"
                  label={t("accounts.gen.lower")}
                  checked={options.lower}
                  onChange={(lower) => update({ lower })}
                />
                <OptionCheck
                  id="gen-upper"
                  label={t("accounts.gen.upper")}
                  checked={options.upper}
                  onChange={(upper) => update({ upper })}
                />
                <OptionCheck
                  id="gen-digits"
                  label={t("accounts.gen.digits09")}
                  checked={options.digits}
                  onChange={(digits) => update({ digits })}
                />
                <OptionCheck
                  id="gen-symbols"
                  label={t("accounts.gen.symbols")}
                  checked={options.symbols}
                  onChange={(symbols) => update({ symbols })}
                />
              </div>
              {options.symbols && (
                <div className="grid gap-1">
                  <Label
                    htmlFor="gen-symbol-set"
                    className="text-xs text-muted-foreground"
                  >
                    {t("accounts.gen.symbolSet")}
                  </Label>
                  <Input
                    id="gen-symbol-set"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-7 font-mono text-xs"
                    placeholder={DEFAULT_SYMBOLS}
                    value={options.symbolSet}
                    onChange={(e) => update({ symbolSet: e.target.value })}
                  />
                </div>
              )}
              <OptionCheck
                id="gen-ambiguous"
                label={t("accounts.gen.avoidAmbiguous")}
                checked={options.avoidAmbiguous}
                onChange={(avoidAmbiguous) => update({ avoidAmbiguous })}
              />
            </>
          )}
          {options.mode === "words" && (
            <>
              <RangeRow
                id="gen-words"
                label={t("accounts.gen.wordCount")}
                value={options.words}
                min={PASSWORD_LIMITS.words[0]}
                max={PASSWORD_LIMITS.words[1]}
                onChange={(words) => update({ words })}
              />
              <div className="flex items-center gap-2">
                <Label
                  htmlFor="gen-separator"
                  className="text-xs text-muted-foreground"
                >
                  {t("accounts.gen.separator")}
                </Label>
                <Input
                  id="gen-separator"
                  autoComplete="off"
                  maxLength={3}
                  className="h-7 w-16 font-mono text-xs"
                  value={options.separator}
                  onChange={(e) => update({ separator: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <OptionCheck
                  id="gen-capitalize"
                  label={t("accounts.gen.capitalize")}
                  checked={options.capitalize}
                  onChange={(capitalize) => update({ capitalize })}
                />
                <OptionCheck
                  id="gen-number"
                  label={t("accounts.gen.addNumber")}
                  checked={options.addNumber}
                  onChange={(addNumber) => update({ addNumber })}
                />
              </div>
            </>
          )}
          {options.mode === "pin" && (
            <RangeRow
              id="gen-pin"
              label={t("accounts.gen.length")}
              value={options.pinLength}
              min={PASSWORD_LIMITS.pinLength[0]}
              max={PASSWORD_LIMITS.pinLength[1]}
              onChange={(pinLength) => update({ pinLength })}
            />
          )}
          <div className="grid gap-1.5 rounded-md border p-2">
            <div className="flex items-center gap-1">
              <code className="min-w-0 flex-1 break-all font-mono text-xs">
                {sample}
              </code>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                title={t("accounts.gen.regenerate")}
                onClick={() => setSample(generatePassword(options))}
              >
                <LuRefreshCw />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                title={t("accounts.gen.copy")}
                disabled={!sample}
                onClick={() => void copyText(sample, t("accounts.copied"))}
              >
                <LuCopy />
              </Button>
            </div>
            <StrengthMeter bits={passwordEntropy(options)} />
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onPick(sample || generatePassword(options));
              setOpen(false);
            }}
          >
            <LuCheck />
            {t("accounts.gen.use")}
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}

// --- Logins ------------------------------------------------------------------

/**
 * The dice puts a nickname into the login at once; the person button lists
 * suggestions for the account's persona and the nickname settings.
 */
export function LoginGenerator({
  persona,
  onPersona,
  onPick,
  update,
}: {
  persona: Persona | null;
  onPersona: (persona: Persona) => void;
  onPick: (nickname: string) => void;
  update: DraftUpdate;
}) {
  const { t, i18n } = useTranslation();
  const [options, setOptions] = useState<NicknameOptions>(() =>
    loadNicknameOptions(),
  );
  const [locale, setLocale] = useState<PersonaLocale>(() =>
    loadPersonaLocale(i18n.language),
  );
  const [seed, setSeed] = useState(randomSeed);
  const [busy, setBusy] = useState(false);

  const suggestions = useMemo(
    () =>
      nicknameSuggestions(
        6,
        options,
        persona ? personaPerson(persona) : undefined,
        seededRandomInt(seed),
      ),
    [options, persona, seed],
  );

  const languageNames = useMemo(() => {
    try {
      return new Intl.DisplayNames([i18n.language], { type: "language" });
    } catch {
      return null;
    }
  }, [i18n.language]);

  const needsPersona = options.style !== "words";

  const newPersona = async (from: PersonaLocale = locale) => {
    setBusy(true);
    try {
      const next = await accountsApi.persona(from);
      onPersona(next);
      setSeed(randomSeed());
      return next;
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const quick = async () => {
    const who = persona ?? (needsPersona ? await newPersona() : null);
    onPick(generateNickname(options, who ? personaPerson(who) : undefined));
  };

  const change = (patch: Partial<Record<keyof NicknameOptions, unknown>>) => {
    const next = normalizeNicknameOptions({ ...options, ...patch });
    setOptions(next);
    saveNicknameOptions(next);
  };

  const changeLocale = (value: string) => {
    const next = normalizePersonaLocale(value, locale);
    setLocale(next);
    savePersonaLocale(next);
    void newPersona(next);
  };

  const toNotes = (who: Persona) => {
    const label = t("accounts.gen.personaLabel");
    update((cur) => ({
      ...cur,
      notes: withPersonaLine(cur.notes, personaLine(who, label), label),
    }));
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="soft"
        className="h-8 shrink-0 gap-1.5 px-2.5"
        title={t("accounts.gen.nickname")}
        disabled={busy}
        onClick={() => void quick()}
      >
        {busy ? <LuLoaderCircle className="animate-spin" /> : <LuDices />}
        <span className="text-xs">{t("accounts.gen.nicknameShort")}</span>
      </Button>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open && !persona && needsPersona) void newPersona();
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="soft"
            className="size-8 shrink-0"
            title={t("accounts.gen.nicknameMenu")}
          >
            <LuUserRound />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {persona && (
            <DropdownMenuLabel className="grid gap-0.5 font-normal">
              <span className="text-sm">
                {`${persona.first_name} ${persona.last_name}`}
              </span>
              <span className="text-xs text-muted-foreground">
                {[persona.birth_date, persona.city, persona.country]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </DropdownMenuLabel>
          )}
          {persona && (
            <DropdownMenuItem onSelect={() => toNotes(persona)}>
              <LuScrollText />
              {t("accounts.gen.personaToNotes")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={busy}
            onSelect={(event) => {
              keepOpen(event);
              void newPersona();
            }}
          >
            <LuRefreshCw />
            {t("accounts.gen.personaNew")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {t("accounts.gen.suggestions")}
          </DropdownMenuLabel>
          {suggestions.map((nick) => (
            <DropdownMenuItem
              key={nick}
              className="font-mono text-sm"
              onSelect={() => onPick(nick)}
            >
              {nick}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            onSelect={(event) => {
              keepOpen(event);
              setSeed(randomSeed());
            }}
          >
            <LuDices />
            {t("accounts.gen.moreSuggestions")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {t("accounts.gen.style")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={options.style}
                onValueChange={(style) => change({ style })}
              >
                {NICKNAME_STYLES.map((style) => (
                  <DropdownMenuRadioItem
                    key={style}
                    value={style}
                    onSelect={keepOpen}
                  >
                    {t(`accounts.gen.styles.${style}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {t("accounts.gen.digits")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={options.digits}
                onValueChange={(digits) => change({ digits })}
              >
                {NICKNAME_DIGITS.map((digits) => (
                  <DropdownMenuRadioItem
                    key={digits}
                    value={digits}
                    onSelect={keepOpen}
                  >
                    {t(`accounts.gen.digitModes.${digits}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {t("accounts.gen.personaCountry")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={locale}
                onValueChange={changeLocale}
              >
                {PERSONA_LOCALES.map((code) => (
                  <DropdownMenuRadioItem key={code} value={code}>
                    {languageNames?.of(code) ?? code}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuCheckboxItem
            checked={options.separators}
            onCheckedChange={(separators) => change({ separators })}
            onSelect={keepOpen}
          >
            {t("accounts.gen.separators")}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

// --- E-mail ------------------------------------------------------------------

const METHOD_ICON = { hme: LuCloud, plus: LuMail, temp: LuHourglass } as const;

/**
 * Makes the account's e-mail on the spot (Hide My Email, a plus alias or a
 * temp mailbox) or takes a free address of the mail hub.
 */
export function EmailPicker({
  account,
  usedEmails,
  mail,
  onPick,
  onOpenHub,
}: {
  account: Account;
  usedEmails: readonly string[];
  mail: MailData;
  onPick: (email: string) => void;
  onOpenHub: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [inbox, setInbox] = useState<MailAliasView | null>(null);
  const [lastKey, setLastKey] = useState(() =>
    loadSetting(EMAIL_METHOD_KEY, normalizeMethodKey),
  );
  const methods = useMemo(
    () => emailMethods(mail.sources, mail.services),
    [mail.sources, mail.services],
  );
  const free = useMemo(
    () => freeAliases(mail.aliases, usedEmails),
    [mail.aliases, usedEmails],
  );
  const current = findAlias(account.email, mail.aliases);
  const hasPrivate = methods.some((method) => method.kind !== "temp");

  const create = async (method: EmailMethod) => {
    setBusy(true);
    try {
      const [alias] = await mailApi.create(emailRequest(method, account));
      if (!alias) return;
      onPick(alias.address);
      const key = methodKey(method);
      setLastKey(key);
      saveSetting(EMAIL_METHOD_KEY, key);
      showSuccessToast(
        t("accounts.gen.emailCreated", { address: alias.address }),
        { sound: null },
      );
      void mail.load();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="soft"
            className="h-8 shrink-0 gap-1.5 px-2.5"
            title={t("accounts.gen.emailCreate")}
            disabled={busy}
          >
            {busy ? <LuLoaderCircle className="animate-spin" /> : <LuMail />}
            <span className="text-xs">{t("accounts.gen.emailShort")}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {t("accounts.gen.emailNew")}
          </DropdownMenuLabel>
          {methods.map((method) => {
            const Icon = METHOD_ICON[method.kind];
            const key = methodKey(method);
            return (
              <DropdownMenuItem key={key} onSelect={() => void create(method)}>
                <Icon />
                <span className="min-w-0 flex-1 truncate">
                  {t(`accounts.gen.email.${method.kind}`, {
                    name: method.title,
                  })}
                </span>
                {key === lastKey && (
                  <LuCheck className="text-muted-foreground" />
                )}
              </DropdownMenuItem>
            );
          })}
          {!hasPrivate && (
            <DropdownMenuItem disabled className="whitespace-normal text-xs">
              {t("accounts.gen.emailNoSources")}
            </DropdownMenuItem>
          )}
          {free.length > 0 && <DropdownMenuSeparator />}
          {free.length > 0 && (
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t("accounts.gen.emailFree")}
            </DropdownMenuLabel>
          )}
          {free.map((alias) => (
            <DropdownMenuItem
              key={alias.id}
              onSelect={() => onPick(alias.address)}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {alias.address}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {t(`mail.kinds.${alias.kind}`)}
              </span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onOpenHub}>
            <LuInbox />
            {t("accounts.gen.emailHub")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {current?.readable && (
        <Button
          type="button"
          size="icon"
          variant="soft"
          className="size-8 shrink-0"
          title={t("accounts.gen.inbox")}
          onClick={() => setInbox(current)}
        >
          <LuInbox />
        </Button>
      )}
      <AliasInboxDialog alias={inbox} onClose={() => setInbox(null)} />
    </>
  );
}

// --- Seed phrase -------------------------------------------------------------

const SEED_SIZES = [12, 24] as const;

/** Recovery phrase or backup codes: hidden until shown, checked as BIP39. */
export function SeedField({
  value,
  onChange,
  shown,
  onShownChange,
}: {
  value: string;
  onChange: (value: string) => void;
  shown: boolean;
  onShownChange: (shown: boolean) => void;
}) {
  const { t } = useTranslation();
  const check = useMemo(() => checkMnemonic(value), [value]);
  let hint = t("accounts.gen.seedHint");
  let tone = "text-muted-foreground";
  if (check.status === "valid") {
    hint = t("accounts.gen.seedValid", { value: check.words });
    tone = "text-success-text";
  } else if (check.status === "checksum") {
    hint = t("accounts.gen.seedChecksum");
    tone = "text-warning-text";
  } else if (check.status === "unknown-word") {
    hint = t("accounts.gen.seedUnknown", {
      position: check.position,
      word: check.word,
    });
    tone = "text-warning-text";
  } else if (check.status === "length") {
    hint = t("accounts.gen.seedLength", { value: check.words });
    tone = "text-warning-text";
  }

  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-1">
        <Label
          htmlFor="acc-seed"
          className="flex-1 text-xs text-muted-foreground"
        >
          {t("accounts.fields.seed")}
        </Label>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-6"
              title={t("accounts.gen.seedGenerate")}
            >
              <LuSprout />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {SEED_SIZES.map((words) => (
              <DropdownMenuItem
                key={words}
                onSelect={() => {
                  onChange(generateMnemonic(words));
                  onShownChange(true);
                }}
              >
                {t("accounts.gen.seedWords", { value: words })}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-6"
          title={
            shown ? t("accounts.gen.seedHide") : t("accounts.gen.seedShow")
          }
          onClick={() => onShownChange(!shown)}
        >
          {shown ? <LuEyeOff /> : <LuEye />}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-6"
          title={t("accounts.gen.copy")}
          disabled={!value.trim()}
          onClick={() => void copyText(value.trim(), t("accounts.copied"))}
        >
          <LuCopy />
        </Button>
      </div>
      {shown ? (
        <Textarea
          id="acc-seed"
          rows={2}
          spellCheck={false}
          autoComplete="off"
          className="font-mono text-xs"
          placeholder={t("accounts.gen.seedPlaceholder")}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id="acc-seed"
          type="password"
          readOnly
          className="h-8 cursor-pointer font-mono text-sm"
          placeholder={t("accounts.gen.seedPlaceholder")}
          value={value}
          onFocus={() => onShownChange(true)}
        />
      )}
      <span className={cn("text-xs", tone)}>{hint}</span>
    </div>
  );
}

// --- Fill in -----------------------------------------------------------------

/**
 * Fills what is still empty: a nickname from a new persona, a password with
 * the remembered settings and an e-mail made the way used last; the persona
 * goes into the notes.
 */
export function AutofillButton({
  draft,
  update,
  persona,
  onPersona,
  mail,
  onFilled,
}: {
  draft: Account;
  update: DraftUpdate;
  persona: Persona | null;
  onPersona: (persona: Persona) => void;
  mail: MailData;
  onFilled: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      let who = persona;
      if (!who) {
        who = await accountsApi
          .persona(loadPersonaLocale(i18n.language))
          .catch(() => null);
        if (who) onPersona(who);
      }
      const nickname = generateNickname(
        loadNicknameOptions(),
        who ? personaPerson(who) : undefined,
      );
      const password = generatePassword(loadPasswordOptions());
      const label = t("accounts.gen.personaLabel");
      const line = who ? personaLine(who, label) : "";
      update((cur) => ({
        ...cur,
        login: cur.login.trim() ? cur.login : nickname,
        password: cur.password || password,
        notes: line ? withPersonaLine(cur.notes, line, label) : cur.notes,
      }));
      onFilled();
      if (draft.email.trim()) return;
      const method = preferredMethod(
        emailMethods(mail.sources, mail.services),
        loadSetting(EMAIL_METHOD_KEY, normalizeMethodKey),
      );
      if (!method) return;
      const login = draft.login.trim() || nickname;
      const [alias] = await mailApi.create(
        emailRequest(method, { ...draft, login }),
      );
      if (alias) {
        update((cur) =>
          cur.email.trim() ? cur : { ...cur, email: alias.address },
        );
        void mail.load();
      }
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      className="mr-auto"
      disabled={busy}
      title={t("accounts.gen.autofillHint")}
      onClick={() => void run()}
    >
      {busy ? <LuLoaderCircle className="animate-spin" /> : <LuWandSparkles />}
      {t("accounts.gen.autofill")}
    </Button>
  );
}
