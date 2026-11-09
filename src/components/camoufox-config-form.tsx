"use client";

import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronRight,
  LuCircleCheck,
  LuCircleX,
  LuDices,
  LuExternalLink,
  LuInfo,
  LuMonitorSmartphone,
  LuRefreshCw,
  LuTriangleAlert,
  LuWandSparkles,
} from "react-icons/lu";
import {
  AnimatedDisclosureChevron,
  AnimatedDisclosureContent,
} from "@/components/ui/animated-disclosure";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import {
  allTimezones,
  applyOs,
  applyResolution,
  COMMON_LOCALES,
  CORE_OPTIONS,
  checkFingerprint,
  describeGpu,
  type FingerprintIssue,
  type FpMap,
  fingerprintScore,
  fitWindow,
  getBool,
  getNum,
  getStr,
  OSCPU,
  PLATFORM,
  parseFingerprint,
  SCREEN_PRESETS,
  setKey,
  setKeys,
  stringifyFingerprint,
  type WebglPair,
} from "@/lib/camoufox-fingerprint";
import { cn } from "@/lib/utils";
import type { CamoufoxConfig, CamoufoxOS } from "@/types";
import { RippleButton } from "./ui/ripple";

export const CAMOUFOX_OS_OPTIONS: CamoufoxOS[] = ["windows", "macos", "linux"];

export function hostCamoufoxOs(): CamoufoxOS {
  if (typeof navigator === "undefined") return "linux";
  const platform = navigator.platform.toLowerCase();
  if (platform.includes("win")) return "windows";
  if (platform.includes("mac")) return "macos";
  return "linux";
}

export function defaultCamoufoxConfig(): CamoufoxConfig {
  return {
    os: hostCamoufoxOs(),
    geoip: true,
    block_webrtc: false,
    refresh_geo_on_launch: true,
  };
}

interface CamoufoxConfigFormProps {
  config: CamoufoxConfig;
  onConfigChange: (key: keyof CamoufoxConfig, value: unknown) => void;
  readOnly?: boolean;
  /** Hide the OS picker (the create dialog renders its own). */
  hideOs?: boolean;
  /** Camoufox version used to generate a fingerprint preview. */
  version?: string;
  /** Saved profile, for "check on a test site". */
  profileId?: string;
}

interface DevicePreset {
  index: number;
  platform?: string | null;
  user_agent?: string | null;
  cores?: number | null;
  touch_points?: number | null;
  screen_width?: number | null;
  screen_height?: number | null;
  color_depth?: number | null;
  pixel_ratio?: number | null;
  gpu_vendor?: string | null;
  gpu_renderer?: string | null;
}

/** Sites that grade a browser fingerprint, for the "check" menu. */
const TEST_SITES: Array<[string, string]> = [
  ["CreepJS", "https://abrahamjuliot.github.io/creepjs/"],
  ["Pixelscan", "https://pixelscan.net/"],
  ["BrowserLeaks", "https://browserleaks.com/"],
  ["Whoer", "https://whoer.net/"],
  ["IPhey", "https://iphey.com/"],
  ["Sannysoft", "https://bot.sannysoft.com/"],
];

const WEBGL_KEY = /^webGl2?(:|Enabled)/;

function Section({
  id,
  title,
  hint,
  open,
  onToggle,
  children,
  badge,
}: {
  id: string;
  title: string;
  hint?: string;
  open: boolean;
  onToggle: (id: string) => void;
  children: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left"
        onClick={() => onToggle(id)}
        aria-expanded={open}
      >
        <AnimatedDisclosureChevron open={open}>
          <LuChevronRight className="size-4 text-muted-foreground" />
        </AnimatedDisclosureChevron>
        <span className="flex-1">
          <span className="text-sm font-medium">{title}</span>
          {hint && !open && (
            <span className="block truncate text-xs text-muted-foreground">
              {hint}
            </span>
          )}
        </span>
        {badge}
      </button>
      <AnimatedDisclosureContent open={open}>
        <div className="grid gap-3 border-t px-3 py-3">{children}</div>
      </AnimatedDisclosureContent>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label className="text-xs">{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NumberInput({
  value,
  onChange,
  disabled,
  placeholder,
  min,
  max,
  step,
}: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <Input
      type="number"
      inputMode="decimal"
      value={value ?? ""}
      disabled={disabled}
      placeholder={placeholder}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        const raw = e.target.value;
        onChange(raw === "" ? undefined : Number(raw));
      }}
    />
  );
}

function IssueIcon({ level }: { level: FingerprintIssue["level"] }) {
  if (level === "error")
    return <LuCircleX className="mt-0.5 size-4 shrink-0 text-destructive" />;
  if (level === "warning")
    return (
      <LuTriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-text" />
    );
  return <LuInfo className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

function scoreTone(score: number): string {
  if (score >= 90) return "bg-success/15 text-success-text";
  if (score >= 70) return "bg-warning/15 text-warning-text";
  return "bg-destructive/15 text-destructive";
}

/**
 * Settings for a Camoufox (anti-detect Firefox) profile: a readable editor
 * over the fingerprint's CAMOU_CONFIG keys with live consistency checks,
 * real-device presets and per-OS GPU choices. The raw JSON stays available
 * under "Advanced".
 */
export function CamoufoxConfigForm({
  config,
  onConfigChange,
  readOnly = false,
  hideOs = false,
  version,
  profileId,
}: CamoufoxConfigFormProps) {
  const { t } = useTranslation();
  const os = (config.os ?? hostCamoufoxOs()) as CamoufoxOS;
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(["device", "check"]),
  );
  const [generating, setGenerating] = useState(false);
  const [webglPairs, setWebglPairs] = useState<WebglPair[]>([]);
  const [devices, setDevices] = useState<DevicePreset[] | null>(null);
  const [firefoxVersion, setFirefoxVersion] = useState<number | null>(null);
  const [rawText, setRawText] = useState<string | null>(null);
  const [fontsText, setFontsText] = useState<string | null>(null);
  const [prefsText, setPrefsText] = useState(() =>
    config.firefox_prefs && Object.keys(config.firefox_prefs).length > 0
      ? JSON.stringify(config.firefox_prefs, null, 2)
      : "",
  );
  const [prefsError, setPrefsError] = useState(false);

  const fp = useMemo(
    () => parseFingerprint(config.fingerprint),
    [config.fingerprint],
  );
  const jsonBroken = !!config.fingerprint?.trim() && fp === null;
  const randomized = config.randomize_fingerprint_on_launch === true;
  const editable = !readOnly && !randomized && fp !== null;
  const geoAuto = config.geoip !== false;

  useEffect(() => {
    let cancelled = false;
    invoke<WebglPair[]>("camoufox_webgl_options", { os })
      .then((pairs) => {
        if (!cancelled) setWebglPairs(pairs);
      })
      .catch(() => {
        if (!cancelled) setWebglPairs([]);
      });
    setDevices(null);
    return () => {
      cancelled = true;
    };
  }, [os]);

  useEffect(() => {
    if (!version) return;
    let cancelled = false;
    invoke<number | null>("camoufox_firefox_version", { version })
      .then((v) => {
        if (!cancelled) setFirefoxVersion(v ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [version]);

  const issues = useMemo(
    () =>
      fp
        ? checkFingerprint(fp, {
            os,
            firefoxVersion,
            geoAuto,
            blockWebgl: config.block_webgl === true,
            blockWebrtc: config.block_webrtc === true,
            webglPairs,
          })
        : [],
    [
      fp,
      os,
      firefoxVersion,
      geoAuto,
      config.block_webgl,
      config.block_webrtc,
      webglPairs,
    ],
  );
  const score = fingerprintScore(issues);

  const toggleSection = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const writeMap = useCallback(
    (next: FpMap) => {
      onConfigChange("fingerprint", stringifyFingerprint(next));
      setRawText(null);
    },
    [onConfigChange],
  );

  const update = (key: string, value: unknown) => {
    if (!fp) return;
    writeMap(setKey(fp, key, value));
  };

  const showError = async (title: string, error: unknown) => {
    const { toast } = await import("sonner");
    toast.error(title, { description: String(error) });
  };

  const generate = async (choice?: {
    preset_index?: number;
    webgl?: [string, string];
  }) => {
    if (!version) return;
    setGenerating(true);
    try {
      const fingerprint = await invoke<string>(
        "camoufox_generate_fingerprint",
        {
          version,
          configJson: JSON.stringify({ ...config, fingerprint: undefined }),
          choice: choice ?? null,
        },
      );
      onConfigChange("fingerprint", fingerprint);
      setRawText(null);
      setFontsText(null);
    } catch (error) {
      await showError(t("camoufox.generateFailed"), error);
    } finally {
      setGenerating(false);
    }
  };

  const applyWebgl = async (vendor: string, renderer: string) => {
    if (!fp) return;
    try {
      const profile = await invoke<FpMap>("camoufox_webgl_profile", {
        os,
        vendor,
        renderer,
      });
      const next: FpMap = {};
      for (const [key, value] of Object.entries(fp)) {
        if (!WEBGL_KEY.test(key)) next[key] = value;
      }
      writeMap({ ...next, ...profile });
    } catch (error) {
      await showError(t("camoufox.fp.webglFailed"), error);
    }
  };

  const resetFonts = async () => {
    if (!fp) return;
    try {
      const fonts = await invoke<string[]>("camoufox_os_fonts", { os });
      writeMap(setKey(fp, "fonts", fonts));
      setFontsText(null);
    } catch (error) {
      await showError(t("camoufox.fp.fontsFailed"), error);
    }
  };

  const runIssue = async (issue: FingerprintIssue) => {
    if (!fp) return;
    if (issue.fix) {
      writeMap(issue.fix(fp));
      return;
    }
    switch (issue.action) {
      case "resetFonts":
        await resetFonts();
        break;
      case "loadWebgl":
      case "pickWebgl": {
        const vendor = getStr(fp, "webGl:vendor");
        const renderer = getStr(fp, "webGl:renderer");
        const known =
          issue.action === "loadWebgl" &&
          webglPairs.find(
            (p) => p.vendor === vendor && p.renderer === renderer,
          );
        const target = known || webglPairs[0];
        if (target) await applyWebgl(target.vendor, target.renderer);
        else setOpen((prev) => new Set(prev).add("webgl"));
        break;
      }
      case "regenerate":
        await generate();
        break;
    }
  };

  const fixAll = async () => {
    if (!fp) return;
    let next = fp;
    for (const issue of issues) {
      if (issue.fix) next = issue.fix(next);
    }
    writeMap(next);
    for (const issue of issues) {
      if (!issue.fix && issue.action && issue.action !== "regenerate") {
        // Async fixes read the latest map through the parent state.
        await runIssue({ ...issue });
      }
    }
  };

  const loadDevices = async () => {
    if (devices !== null || !version) return;
    try {
      setDevices(
        await invoke<DevicePreset[]>("camoufox_device_presets", {
          os,
          version,
        }),
      );
    } catch {
      setDevices([]);
    }
  };

  const openTestSite = async (url: string) => {
    if (!profileId) return;
    try {
      await invoke("freenut_open_url_in_profiles", {
        profileIds: [profileId],
        url,
      });
    } catch (error) {
      await showError(t("camoufox.fp.openFailed"), error);
    }
  };

  const toggle = (key: keyof CamoufoxConfig, label: string, hint?: string) => (
    <div className="flex items-start gap-3">
      <Checkbox
        id={`camoufox-${key}`}
        checked={config[key] === true}
        disabled={readOnly}
        onCheckedChange={(checked) => onConfigChange(key, checked === true)}
      />
      <div className="grid gap-0.5">
        <Label htmlFor={`camoufox-${key}`} className="cursor-pointer">
          {label}
        </Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );

  // ---- derived values ---------------------------------------------------
  const v = (key: string) => (fp ? getStr(fp, key) : undefined);
  const n = (key: string) => (fp ? getNum(fp, key) : undefined);
  const width = n("screen.width");
  const height = n("screen.height");
  const gpuVendor = v("webGl:vendor");
  const gpuRenderer = v("webGl:renderer");
  const fonts = fp && Array.isArray(fp.fonts) ? (fp.fonts as string[]) : [];
  const deviceLine = fp
    ? [
        t(`camoufox.osName.${os}`),
        width && height ? `${width}×${height}` : "",
        n("navigator.hardwareConcurrency")
          ? t("camoufox.fp.cores", {
              count: n("navigator.hardwareConcurrency"),
            })
          : "",
        config.block_webgl ? "" : describeGpu(gpuRenderer),
        v("timezone") ?? "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const resolutionValue =
    width &&
    height &&
    SCREEN_PRESETS[os].some(([w, h]) => w === width && h === height)
      ? `${width}x${height}`
      : "custom";
  const gpuValue =
    gpuVendor && gpuRenderer
      ? webglPairs.findIndex(
          (p) => p.vendor === gpuVendor && p.renderer === gpuRenderer,
        )
      : -1;
  const timezones = useMemo(() => allTimezones(), []);
  const errors = issues.filter((i) => i.level === "error").length;
  const warnings = issues.filter((i) => i.level === "warning").length;

  const disabledNote = randomized ? (
    <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
      {t("camoufox.fp.randomizedNote")}
    </p>
  ) : null;

  return (
    <div className="space-y-4">
      {/* ---- Device ------------------------------------------------------ */}
      <Section
        id="device"
        title={t("camoufox.fp.sections.device")}
        hint={deviceLine || t("camoufox.fingerprintAuto")}
        open={open.has("device")}
        onToggle={toggleSection}
      >
        {!hideOs && (
          <Field label={t("camoufox.os")} hint={t("camoufox.osHint")}>
            <Select
              value={os}
              disabled={readOnly}
              onValueChange={(value) => {
                onConfigChange("os", value);
                // A fingerprint is generated for one OS; make a fresh one.
                onConfigChange("fingerprint", undefined);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CAMOUFOX_OS_OPTIONS.map((o) => (
                  <SelectItem key={o} value={o}>
                    {t(`camoufox.osName.${o}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        {fp ? (
          <div className="rounded-md bg-muted/50 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <LuMonitorSmartphone className="size-4 shrink-0 text-muted-foreground" />
              <span className="font-medium">{deviceLine}</span>
            </div>
            <p className="mt-1 break-all text-muted-foreground">
              {v("navigator.userAgent")}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {jsonBroken
              ? t("camoufox.invalidFingerprint")
              : t("camoufox.fp.notYet")}
          </p>
        )}

        {!readOnly && version && (
          <div className="flex flex-wrap items-center gap-2">
            <RippleButton
              variant="outline"
              size="sm"
              onClick={() => void generate()}
              disabled={generating}
            >
              <LuRefreshCw className={generating ? "animate-spin" : ""} />
              {fp ? t("camoufox.regenerate") : t("camoufox.fp.generateNow")}
            </RippleButton>
            <Select
              value=""
              onOpenChange={(isOpen) => {
                if (isOpen) void loadDevices();
              }}
              onValueChange={(value) =>
                void generate({ preset_index: Number(value) })
              }
              disabled={generating}
            >
              <SelectTrigger size="sm" className="h-8 w-auto gap-2 text-xs">
                <SelectValue placeholder={t("camoufox.fp.realDevice")} />
              </SelectTrigger>
              <SelectContent className="max-h-80">
                {devices === null ? (
                  <div className="px-2 py-1.5 text-xs text-muted-foreground">
                    {t("common.buttons.loading")}
                  </div>
                ) : devices.length === 0 ? (
                  <div className="px-2 py-1.5 text-xs text-muted-foreground">
                    {t("camoufox.fp.noDevices")}
                  </div>
                ) : (
                  devices.map((d) => (
                    <SelectItem key={d.index} value={String(d.index)}>
                      {[
                        d.screen_width && d.screen_height
                          ? `${d.screen_width}×${d.screen_height}`
                          : "",
                        d.cores
                          ? t("camoufox.fp.cores", { count: d.cores })
                          : "",
                        describeGpu(d.gpu_renderer ?? undefined),
                        d.touch_points ? t("camoufox.fp.touch") : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            {profileId && fp && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <RippleButton variant="ghost" size="sm">
                    <LuExternalLink />
                    {t("camoufox.fp.testSites")}
                  </RippleButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {TEST_SITES.map(([name, url]) => (
                    <DropdownMenuItem
                      key={url}
                      onSelect={() => void openTestSite(url)}
                    >
                      {name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {t("camoufox.fp.realDeviceHint")}
        </p>
      </Section>

      {/* ---- Consistency check -------------------------------------------- */}
      {fp && (
        <Section
          id="check"
          title={t("camoufox.fp.sections.check")}
          hint={
            issues.length === 0
              ? t("camoufox.fp.allGood")
              : t("camoufox.fp.issueSummary", { errors, warnings })
          }
          open={open.has("check")}
          onToggle={toggleSection}
          badge={
            <span
              className={cn(
                "rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums",
                scoreTone(score),
              )}
              title={t("camoufox.fp.scoreHint")}
            >
              {score}/100
            </span>
          }
        >
          {issues.length === 0 ? (
            <p className="flex items-center gap-2 text-xs text-success-text">
              <LuCircleCheck className="size-4" />
              {t("camoufox.fp.allGoodLong")}
            </p>
          ) : (
            <ul className="grid gap-2">
              {issues.map((issue) => (
                <li key={issue.id} className="flex items-start gap-2 text-xs">
                  <IssueIcon level={issue.level} />
                  <span className="flex-1">
                    {t(`camoufox.fp.issue.${issue.id}`, issue.params ?? {})}
                  </span>
                  {editable && (issue.fix || issue.action) && (
                    <button
                      type="button"
                      className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10"
                      onClick={() => void runIssue(issue)}
                    >
                      {t("camoufox.fp.fix")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {editable && issues.some((i) => i.fix || i.action) && (
            <div>
              <RippleButton
                size="sm"
                variant="outline"
                onClick={() => void fixAll()}
              >
                <LuWandSparkles />
                {t("camoufox.fp.fixAll")}
              </RippleButton>
            </div>
          )}
        </Section>
      )}

      {/* ---- Browser & system --------------------------------------------- */}
      {fp && (
        <Section
          id="navigator"
          title={t("camoufox.fp.sections.navigator")}
          hint={[
            v("navigator.platform"),
            n("navigator.hardwareConcurrency")
              ? t("camoufox.fp.cores", {
                  count: n("navigator.hardwareConcurrency"),
                })
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}
          open={open.has("navigator")}
          onToggle={toggleSection}
        >
          {disabledNote}
          <Field
            label={t("fingerprint.userAgent")}
            hint={t("camoufox.fp.userAgentHint")}
          >
            <div className="flex gap-2">
              <Input
                value={v("navigator.userAgent") ?? ""}
                disabled={!editable}
                onChange={(e) => update("navigator.userAgent", e.target.value)}
                className="font-mono text-xs"
              />
              <RippleButton
                variant="outline"
                size="sm"
                disabled={!editable}
                title={t("camoufox.fp.matchOs")}
                onClick={() => fp && writeMap(applyOs(fp, os, firefoxVersion))}
              >
                <LuWandSparkles />
              </RippleButton>
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("fingerprint.platform")}>
              <Select
                value={v("navigator.platform") ?? ""}
                disabled={!editable}
                onValueChange={(value) => update("navigator.platform", value)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={PLATFORM[os]} />
                </SelectTrigger>
                <SelectContent>
                  {Object.values(PLATFORM).map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={t("fingerprint.osCpu")}>
              <Input
                value={v("navigator.oscpu") ?? ""}
                placeholder={OSCPU[os]}
                disabled={!editable}
                onChange={(e) => update("navigator.oscpu", e.target.value)}
              />
            </Field>
            <Field
              label={t("camoufox.fp.coresLabel")}
              hint={t("camoufox.fp.coresHint")}
            >
              <Select
                value={String(n("navigator.hardwareConcurrency") ?? "")}
                disabled={!editable}
                onValueChange={(value) =>
                  update("navigator.hardwareConcurrency", Number(value))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                  {CORE_OPTIONS.map((c) => (
                    <SelectItem key={c} value={String(c)}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label={t("fingerprint.maxTouchPoints")}
              hint={t("camoufox.fp.touchHint")}
            >
              <Select
                value={String(n("navigator.maxTouchPoints") ?? 0)}
                disabled={!editable}
                onValueChange={(value) =>
                  update("navigator.maxTouchPoints", Number(value))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[0, 1, 2, 5, 10].map((c) => (
                    <SelectItem key={c} value={String(c)}>
                      {c === 0 ? t("camoufox.fp.noTouch") : c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={t("fingerprint.doNotTrack")}>
              <Select
                value={v("navigator.doNotTrack") ?? "unspecified"}
                disabled={!editable}
                onValueChange={(value) =>
                  update(
                    "navigator.doNotTrack",
                    value === "unspecified" ? undefined : value,
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unspecified">
                    {t("fingerprint.dntUnspecified")}
                  </SelectItem>
                  <SelectItem value="1">
                    {t("fingerprint.dntNotAllowed")}
                  </SelectItem>
                  <SelectItem value="0">
                    {t("fingerprint.dntAllowed")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <div className="flex items-end pb-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="fp-gpc"
                  checked={
                    getBool(fp, "navigator.globalPrivacyControl") === true
                  }
                  disabled={!editable}
                  onCheckedChange={(checked) =>
                    update(
                      "navigator.globalPrivacyControl",
                      checked === true ? true : undefined,
                    )
                  }
                />
                <Label htmlFor="fp-gpc" className="cursor-pointer text-xs">
                  Global Privacy Control
                </Label>
              </div>
            </div>
          </div>
        </Section>
      )}

      {/* ---- Screen & window ----------------------------------------------- */}
      {fp && (
        <Section
          id="screen"
          title={t("camoufox.fp.sections.screen")}
          hint={width && height ? `${width}×${height}` : undefined}
          open={open.has("screen")}
          onToggle={toggleSection}
        >
          {disabledNote}
          <Field label={t("fingerprint.screenResolution")}>
            <Select
              value={resolutionValue}
              disabled={!editable}
              onValueChange={(value) => {
                if (value === "custom" || !fp) return;
                const [w, h] = value.split("x").map(Number);
                writeMap(applyResolution(fp, os, w, h));
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCREEN_PRESETS[os].map(([w, h]) => (
                  <SelectItem key={`${w}x${h}`} value={`${w}x${h}`}>
                    {w}×{h}
                  </SelectItem>
                ))}
                <SelectItem value="custom">
                  {t("camoufox.fp.customSize")}
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label={t("fingerprint.screenWidth")}>
              <NumberInput
                value={width}
                disabled={!editable}
                onChange={(x) => update("screen.width", x)}
              />
            </Field>
            <Field label={t("fingerprint.screenHeight")}>
              <NumberInput
                value={height}
                disabled={!editable}
                onChange={(x) => update("screen.height", x)}
              />
            </Field>
            <Field label={t("fingerprint.availableWidth")}>
              <NumberInput
                value={n("screen.availWidth")}
                disabled={!editable}
                onChange={(x) => update("screen.availWidth", x)}
              />
            </Field>
            <Field label={t("fingerprint.availableHeight")}>
              <NumberInput
                value={n("screen.availHeight")}
                disabled={!editable}
                onChange={(x) => update("screen.availHeight", x)}
              />
            </Field>
            <Field label={t("fingerprint.outerWidth")}>
              <NumberInput
                value={n("window.outerWidth")}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("window.outerWidth", x)}
              />
            </Field>
            <Field label={t("fingerprint.outerHeight")}>
              <NumberInput
                value={n("window.outerHeight")}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("window.outerHeight", x)}
              />
            </Field>
            <Field label={t("fingerprint.innerWidth")}>
              <NumberInput
                value={n("window.innerWidth")}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("window.innerWidth", x)}
              />
            </Field>
            <Field label={t("fingerprint.innerHeight")}>
              <NumberInput
                value={n("window.innerHeight")}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("window.innerHeight", x)}
              />
            </Field>
            <Field label={t("fingerprint.screenX")}>
              <NumberInput
                value={n("window.screenX")}
                disabled={!editable}
                onChange={(x) => update("window.screenX", x)}
              />
            </Field>
            <Field label={t("fingerprint.screenY")}>
              <NumberInput
                value={n("window.screenY")}
                disabled={!editable}
                onChange={(x) => update("window.screenY", x)}
              />
            </Field>
            <Field label={t("fingerprint.colorDepth")}>
              <Select
                value={String(n("screen.colorDepth") ?? 24)}
                disabled={!editable}
                onValueChange={(value) =>
                  fp &&
                  writeMap(
                    setKeys(fp, {
                      "screen.colorDepth": Number(value),
                      "screen.pixelDepth": Number(value),
                    }),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="24">24</SelectItem>
                  <SelectItem value="30">30</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <RippleButton
              variant="outline"
              size="sm"
              disabled={!editable}
              onClick={() => fp && writeMap(fitWindow(fp, os))}
            >
              <LuWandSparkles />
              {t("camoufox.fp.fitWindow")}
            </RippleButton>
            <p className="text-xs text-muted-foreground">
              {t("camoufox.fp.windowHint")}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("camoufox.maxWidth")}>
              <NumberInput
                value={config.screen_max_width}
                min={320}
                disabled={readOnly}
                onChange={(x) => onConfigChange("screen_max_width", x)}
              />
            </Field>
            <Field label={t("camoufox.maxHeight")}>
              <NumberInput
                value={config.screen_max_height}
                min={240}
                disabled={readOnly}
                onChange={(x) => onConfigChange("screen_max_height", x)}
              />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("camoufox.fp.screenLimitHint")}
          </p>
        </Section>
      )}

      {/* ---- Location & language ------------------------------------------ */}
      <Section
        id="location"
        title={t("camoufox.fp.sections.location")}
        hint={
          geoAuto
            ? t("camoufox.fp.locationAuto")
            : [
                v("timezone"),
                [v("locale:language"), v("locale:region")]
                  .filter(Boolean)
                  .join("-"),
              ]
                .filter(Boolean)
                .join(" · ")
        }
        open={open.has("location")}
        onToggle={toggleSection}
      >
        <div className="grid gap-2">
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="radio"
              className="mt-1"
              checked={geoAuto}
              disabled={readOnly}
              onChange={() => onConfigChange("geoip", true)}
            />
            <span>
              {t("camoufox.fp.locationAutoLabel")}
              <span className="block text-xs text-muted-foreground">
                {t("camoufox.fp.locationAutoHint")}
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="radio"
              className="mt-1"
              checked={!geoAuto}
              disabled={readOnly}
              onChange={() => onConfigChange("geoip", false)}
            />
            <span>
              {t("camoufox.fp.locationManualLabel")}
              <span className="block text-xs text-muted-foreground">
                {t("camoufox.fp.locationManualHint")}
              </span>
            </span>
          </label>
        </div>
        {geoAuto &&
          toggle(
            "refresh_geo_on_launch",
            t("camoufox.refreshGeo"),
            t("camoufox.refreshGeoHint"),
          )}
        {fp && (
          <>
            <datalist id="fp-timezones">
              {timezones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("fingerprint.timezoneIana")}
                className="col-span-2"
              >
                <Input
                  list="fp-timezones"
                  value={v("timezone") ?? ""}
                  placeholder={
                    geoAuto ? t("camoufox.fp.fromProxy") : "Europe/Berlin"
                  }
                  disabled={!editable || geoAuto}
                  onChange={(e) => update("timezone", e.target.value.trim())}
                />
              </Field>
              <Field
                label={t("camoufox.fp.quickLocale")}
                className="col-span-2"
              >
                <Select
                  value=""
                  disabled={!editable || geoAuto}
                  onValueChange={(value) => {
                    const [language, region] = value.split("-");
                    if (fp)
                      writeMap(
                        setKeys(fp, {
                          "locale:language": language,
                          "locale:region": region,
                        }),
                      );
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue
                      placeholder={t("camoufox.fp.quickLocalePlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {COMMON_LOCALES.map(([language, region]) => (
                      <SelectItem
                        key={`${language}-${region}`}
                        value={`${language}-${region}`}
                      >
                        {language}-{region}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label={t("fingerprint.language")}>
                <Input
                  value={v("locale:language") ?? ""}
                  placeholder={geoAuto ? t("camoufox.fp.fromProxy") : "en"}
                  disabled={!editable || geoAuto}
                  onChange={(e) =>
                    update("locale:language", e.target.value.trim())
                  }
                />
              </Field>
              <Field label={t("fingerprint.region")}>
                <Input
                  value={v("locale:region") ?? ""}
                  placeholder={geoAuto ? t("camoufox.fp.fromProxy") : "US"}
                  disabled={!editable || geoAuto}
                  onChange={(e) =>
                    update("locale:region", e.target.value.trim().toUpperCase())
                  }
                />
              </Field>
              <Field
                label={t("camoufox.fp.allLanguages")}
                hint={t("camoufox.fp.allLanguagesHint")}
                className="col-span-2"
              >
                <Input
                  value={v("locale:all") ?? ""}
                  placeholder="en-US, en"
                  disabled={!editable}
                  onChange={(e) => update("locale:all", e.target.value)}
                />
              </Field>
              <Field label={t("fingerprint.latitude")}>
                <NumberInput
                  value={n("geolocation:latitude")}
                  step={0.0001}
                  placeholder={geoAuto ? t("camoufox.fp.fromProxy") : ""}
                  disabled={!editable || geoAuto}
                  onChange={(x) => update("geolocation:latitude", x)}
                />
              </Field>
              <Field label={t("fingerprint.longitude")}>
                <NumberInput
                  value={n("geolocation:longitude")}
                  step={0.0001}
                  placeholder={geoAuto ? t("camoufox.fp.fromProxy") : ""}
                  disabled={!editable || geoAuto}
                  onChange={(x) => update("geolocation:longitude", x)}
                />
              </Field>
              <Field label={t("fingerprint.accuracy")}>
                <NumberInput
                  value={n("geolocation:accuracy")}
                  disabled={!editable || geoAuto}
                  onChange={(x) => update("geolocation:accuracy", x)}
                />
              </Field>
            </div>
          </>
        )}
      </Section>

      {/* ---- WebGL ------------------------------------------------------------ */}
      <Section
        id="webgl"
        title={t("camoufox.fp.sections.webgl")}
        hint={
          config.block_webgl
            ? t("camoufox.fp.webglOff")
            : describeGpu(gpuRenderer)
        }
        open={open.has("webgl")}
        onToggle={toggleSection}
      >
        {toggle(
          "block_webgl",
          t("camoufox.blockWebgl"),
          t("camoufox.blockWebglHint"),
        )}
        {fp && !config.block_webgl && (
          <>
            <Field label={t("camoufox.fp.gpu")} hint={t("camoufox.fp.gpuHint")}>
              <Select
                value={gpuValue >= 0 ? String(gpuValue) : ""}
                disabled={!editable || webglPairs.length === 0}
                onValueChange={(value) => {
                  const pair = webglPairs[Number(value)];
                  if (pair) void applyWebgl(pair.vendor, pair.renderer);
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue
                    placeholder={
                      gpuRenderer
                        ? describeGpu(gpuRenderer)
                        : t("camoufox.fp.gpuPick")
                    }
                  />
                </SelectTrigger>
                <SelectContent className="max-h-80">
                  {webglPairs.map((pair, index) => (
                    <SelectItem
                      key={`${pair.vendor}|${pair.renderer}`}
                      value={String(index)}
                    >
                      <span className="flex w-full items-center justify-between gap-3">
                        <span>{describeGpu(pair.renderer)}</span>
                        {pair.share !== undefined && (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {(pair.share * 100).toFixed(
                              pair.share < 0.01 ? 1 : 0,
                            )}
                            %
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">
                {t("fingerprint.webglVendor")}
              </dt>
              <dd className="break-all">{gpuVendor ?? "—"}</dd>
              <dt className="text-muted-foreground">
                {t("fingerprint.webglRenderer")}
              </dt>
              <dd className="break-all">{gpuRenderer ?? "—"}</dd>
            </dl>
          </>
        )}
      </Section>

      {/* ---- Canvas, fonts, audio, media ----------------------------------- */}
      {fp && (
        <Section
          id="noise"
          title={t("camoufox.fp.sections.noise")}
          hint={t("camoufox.fp.noiseHint", { fonts: fonts.length })}
          open={open.has("noise")}
          onToggle={toggleSection}
        >
          {disabledNote}
          <Field
            label={t("camoufox.fp.canvasOffset")}
            hint={t("camoufox.fp.canvasOffsetHint")}
          >
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={-50}
                max={50}
                value={n("canvas:aaOffset") ?? 0}
                disabled={!editable}
                onChange={(e) =>
                  update("canvas:aaOffset", Number(e.target.value))
                }
                className="flex-1 accent-primary"
              />
              <span className="w-10 text-right text-xs tabular-nums">
                {n("canvas:aaOffset") ?? 0}
              </span>
              <RippleButton
                variant="ghost"
                size="sm"
                disabled={!editable}
                title={t("camoufox.fp.random")}
                onClick={() =>
                  update(
                    "canvas:aaOffset",
                    Math.round(Math.random() * 100) - 50 || 7,
                  )
                }
              >
                <LuDices />
              </RippleButton>
            </div>
          </Field>
          <Field
            label={t("camoufox.fp.fontsLabel", { count: fonts.length })}
            hint={t("camoufox.fp.fontsHint")}
          >
            <Textarea
              className="min-h-28 font-mono text-xs"
              value={fontsText ?? fonts.join("\n")}
              disabled={!editable}
              onChange={(e) => {
                setFontsText(e.target.value);
                const list = e.target.value
                  .split("\n")
                  .map((f) => f.trim())
                  .filter(Boolean);
                update("fonts", list.length ? list : undefined);
              }}
              onBlur={() => setFontsText(null)}
            />
            <div className="flex flex-wrap gap-2">
              <RippleButton
                variant="outline"
                size="sm"
                disabled={!editable}
                onClick={() => void resetFonts()}
              >
                <LuRefreshCw />
                {t("camoufox.fp.osFonts")}
              </RippleButton>
              <RippleButton
                variant="ghost"
                size="sm"
                disabled={!editable}
                onClick={() =>
                  update(
                    "fonts:spacing_seed",
                    Math.floor(Math.random() * 1_073_741_824),
                  )
                }
              >
                <LuDices />
                {t("camoufox.fp.newFontSeed")}
              </RippleButton>
            </div>
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label={t("fingerprint.sampleRate")}>
              <Select
                value={String(n("AudioContext:sampleRate") ?? "default")}
                disabled={!editable}
                onValueChange={(value) =>
                  update(
                    "AudioContext:sampleRate",
                    value === "default" ? undefined : Number(value),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">
                    {t("camoufox.fp.real")}
                  </SelectItem>
                  <SelectItem value="44100">44100</SelectItem>
                  <SelectItem value="48000">48000</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field label={t("fingerprint.maxChannelCount")}>
              <Select
                value={String(n("AudioContext:maxChannelCount") ?? "default")}
                disabled={!editable}
                onValueChange={(value) =>
                  update(
                    "AudioContext:maxChannelCount",
                    value === "default" ? undefined : Number(value),
                  )
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">
                    {t("camoufox.fp.real")}
                  </SelectItem>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="6">6</SelectItem>
                  <SelectItem value="8">8</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field label={t("camoufox.fp.latency")}>
              <NumberInput
                value={n("AudioContext:outputLatency")}
                step={0.001}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("AudioContext:outputLatency", x)}
              />
            </Field>
            <Field label={t("camoufox.fp.micros")}>
              <NumberInput
                value={n("mediaDevices:micros")}
                min={0}
                max={8}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("mediaDevices:micros", x)}
              />
            </Field>
            <Field label={t("camoufox.fp.webcams")}>
              <NumberInput
                value={n("mediaDevices:webcams")}
                min={0}
                max={8}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("mediaDevices:webcams", x)}
              />
            </Field>
            <Field label={t("camoufox.fp.speakers")}>
              <NumberInput
                value={n("mediaDevices:speakers")}
                min={0}
                max={8}
                placeholder={t("camoufox.fp.real")}
                disabled={!editable}
                onChange={(x) => update("mediaDevices:speakers", x)}
              />
            </Field>
          </div>
        </Section>
      )}

      {/* ---- Privacy & behaviour ------------------------------------------- */}
      <Section
        id="privacy"
        title={t("camoufox.privacy")}
        open={open.has("privacy")}
        onToggle={toggleSection}
      >
        {toggle(
          "block_webrtc",
          t("camoufox.blockWebrtc"),
          t("camoufox.fp.webrtcHint"),
        )}
        {fp && !config.block_webrtc && v("webrtc:ipv4") && (
          <p className="text-xs text-muted-foreground">
            {t("camoufox.fp.webrtcIp", { ip: v("webrtc:ipv4") })}
          </p>
        )}
        {toggle("block_images", t("camoufox.blockImages"))}
        {toggle(
          "randomize_fingerprint_on_launch",
          t("camoufox.randomize"),
          t("camoufox.randomizeHint"),
        )}
      </Section>

      {/* ---- Advanced ------------------------------------------------------- */}
      <Section
        id="advanced"
        title={t("camoufox.fp.sections.advanced")}
        hint={t("camoufox.fp.advancedHint")}
        open={open.has("advanced")}
        onToggle={toggleSection}
      >
        <Field
          label={t("camoufox.fingerprintJson")}
          hint={t("fingerprint.advancedWarning")}
        >
          <Textarea
            className="min-h-48 font-mono text-xs"
            value={
              rawText ??
              (fp ? JSON.stringify(fp, null, 2) : (config.fingerprint ?? ""))
            }
            disabled={readOnly}
            placeholder="{}"
            aria-invalid={
              rawText !== null &&
              parseFingerprint(rawText) === null &&
              rawText.trim() !== ""
            }
            onChange={(e) => {
              const text = e.target.value;
              setRawText(text);
              if (!text.trim()) {
                onConfigChange("fingerprint", undefined);
                return;
              }
              const parsed = parseFingerprint(text);
              if (parsed)
                onConfigChange("fingerprint", stringifyFingerprint(parsed));
            }}
            onBlur={() => {
              if (rawText !== null && parseFingerprint(rawText) !== null)
                setRawText(null);
            }}
          />
        </Field>
        <Field
          label={t("camoufox.firefoxPrefs")}
          hint={
            prefsError ? t("camoufox.prefsInvalid") : t("camoufox.prefsHint")
          }
        >
          <Textarea
            className="min-h-24 font-mono text-xs"
            value={prefsText}
            disabled={readOnly}
            placeholder={'{\n  "media.autoplay.default": 5\n}'}
            aria-invalid={prefsError}
            onChange={(e) => {
              const text = e.target.value;
              setPrefsText(text);
              if (!text.trim()) {
                setPrefsError(false);
                onConfigChange("firefox_prefs", undefined);
                return;
              }
              try {
                const parsed = JSON.parse(text);
                if (
                  parsed &&
                  typeof parsed === "object" &&
                  !Array.isArray(parsed)
                ) {
                  setPrefsError(false);
                  onConfigChange("firefox_prefs", parsed);
                } else {
                  setPrefsError(true);
                }
              } catch {
                setPrefsError(true);
              }
            }}
          />
        </Field>
      </Section>
    </div>
  );
}
