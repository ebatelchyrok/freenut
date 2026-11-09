"use client";

import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuDices, LuInfo, LuShuffle, LuTriangleAlert } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { translateBackendError } from "@/lib/backend-errors";
import { allTimezones, isValidTimezone } from "@/lib/camoufox-fingerprint";
import { getCurrentOS } from "@/lib/platform";
import { showErrorToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import {
  applyRealProfile,
  applyUserAgent,
  CPU_CHOICES,
  chromeUserAgent,
  type Fp,
  fontList,
  formatShare,
  getNumber,
  getString,
  gpuChoices,
  gpuName,
  gpuOf,
  gpuShare,
  hardwareShare,
  MEMORY_CHOICES,
  majorOf,
  majorOfUserAgent,
  noiseOn,
  osOfUserAgent,
  parseFontText,
  parseFp,
  RARE_SHARE,
  type RealLimits,
  randomRealProfile,
  screenPresets,
  screenShare,
  setGpu,
  setHardware,
  setNoise,
  setPath,
  setScreen,
  setWindowsVersion,
  stringifyFp,
  type WalnutOs,
  windowsVersionOf,
} from "@/lib/walnut-fingerprint";
import type { WalnutConfig, WebRtcMode } from "@/types";

interface Finding {
  severity: "warning" | "info";
  code: string;
  path: string;
  detail: string;
}

export interface StudioResult {
  fingerprint: string;
  webrtc_mode: WebRtcMode;
  languages: string[];
}

interface StudioProps {
  isOpen: boolean;
  onClose: () => void;
  config: WalnutConfig;
  /** Installed Walnut version, e.g. "156.0.8078.79". */
  version?: string;
  readOnly?: boolean;
  onApply: (result: StudioResult) => void;
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T | null;
  options: Array<{ value: T; label: string; title?: string; off?: boolean }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex flex-wrap gap-1 rounded-lg bg-foreground/6 p-1"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.title}
            disabled={disabled || option.off}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex min-w-9 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-primary/15 text-primary-text ring-1 ring-primary/50"
                : "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
              "disabled:cursor-not-allowed disabled:opacity-40",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid items-start gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
      <div className="pt-1.5 text-sm text-muted-foreground">{label}</div>
      <div className="grid min-w-0 gap-2">
        {children}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-4">
      <h3 className="border-b pb-1.5 text-xs font-semibold uppercase tracking-wider">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function WalnutFingerprintStudio({
  isOpen,
  onClose,
  config,
  version,
  readOnly = false,
  onApply,
}: StudioProps) {
  const { t } = useTranslation();
  const detected = getCurrentOS();
  const hostOs: WalnutOs =
    detected === "macos" || detected === "linux" ? detected : "windows";
  const major = majorOf(version);

  const [fp, setFp] = useState<Fp | null>(null);
  const [baselineFonts, setBaselineFonts] = useState<string[] | null>(null);
  const [fontsMode, setFontsMode] = useState<"real" | "preset" | "manual">(
    "preset",
  );
  const [fontsText, setFontsText] = useState("");
  const [webrtc, setWebrtc] = useState<WebRtcMode>("auto");
  const [languagesText, setLanguagesText] = useState("");
  const [loading, setLoading] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [limits, setLimits] = useState<RealLimits>({});

  const adopt = useCallback((next: Fp) => {
    setFp(next);
    const fonts = fontList(next);
    setBaselineFonts(fonts);
    setFontsMode(fonts ? "preset" : "real");
    setFontsText((fonts ?? []).join("\n"));
  }, []);

  const generate = useCallback(async () => {
    setLoading(true);
    try {
      const sample = await invoke<{ fingerprint: string }>(
        "generate_sample_fingerprint",
        { browser: "walnut", version: version ?? "", configJson: "{}" },
      );
      const parsed = parseFp(sample.fingerprint);
      if (parsed) adopt(parsed);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setLoading(false);
    }
  }, [adopt, t, version]);

  // Open: load the profile's fingerprint, or make one. The latest props are
  // read through a ref so the draft is only reset when the dialog opens.
  const latest = useRef({ config, adopt, generate });
  latest.current = { config, adopt, generate };
  useEffect(() => {
    if (!isOpen) return;
    const current = latest.current;
    setWebrtc(current.config.webrtc_mode ?? "auto");
    setLanguagesText((current.config.languages ?? []).join(", "));
    const parsed = parseFp(current.config.fingerprint);
    if (parsed) current.adopt(parsed);
    else {
      setFp(null);
      void current.generate();
    }
  }, [isOpen]);

  // What this computer can back; a random pick never claims more.
  useEffect(() => {
    if (!isOpen) return;
    invoke<{ cpus: number; memoryGb: number }>("walnut_host_limits")
      .then((l) => setLimits({ cpus: l.cpus, memoryGb: l.memoryGb }))
      .catch(() => setLimits({}));
  }, [isOpen]);

  const fingerprintText = useMemo(() => (fp ? stringifyFp(fp) : ""), [fp]);

  // Live realism check, debounced.
  useEffect(() => {
    if (!isOpen || !fingerprintText) {
      setFindings([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<Finding[]>("audit_walnut_fingerprint", {
        fingerprint: fingerprintText,
      })
        .then((result) => {
          if (!cancelled) setFindings(result);
        })
        .catch(() => {
          if (!cancelled) setFindings([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, fingerprintText]);

  const update = (change: (current: Fp) => Fp) =>
    setFp((current) => (current ? change(current) : current));

  const uaOs = osOfUserAgent(getString(fp ?? {}, ["userAgent"])) ?? hostOs;
  const os: WalnutOs = hostOs;
  const winVersion = fp ? windowsVersionOf(fp) : null;
  const uaManual = fp ? getString(fp, ["userAgent"]) !== undefined : false;
  const cores = fp ? getNumber(fp, ["navigator", "hardwareConcurrency"]) : 0;
  const memory = fp ? getNumber(fp, ["navigator", "deviceMemory"]) : 0;
  const gpu = fp ? gpuOf(fp, os) : null;
  const gpuManual = fp
    ? getString(fp, ["webgl", "renderer"]) !== undefined
    : false;
  const screen = fp
    ? {
        width: getNumber(fp, ["screen", "width"]),
        height: getNumber(fp, ["screen", "height"]),
      }
    : { width: undefined, height: undefined };
  const timezone = fp ? getString(fp, ["timezone"]) : undefined;
  const zones = useMemo(() => allTimezones(), []);
  const languages = languagesText
    .split(/[\s,;]+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const noiseRow = (
    key: "canvas" | "audio" | "clientRects" | "textMetrics",
    label: string,
    hint?: string,
  ) => (
    <Row label={label} hint={hint}>
      <Segmented
        label={label}
        disabled={readOnly || !fp}
        value={fp ? (noiseOn(fp, key) ? "noise" : "real") : null}
        options={[
          { value: "real", label: t("walnutFp.real") },
          { value: "noise", label: t("walnutFp.noise") },
        ]}
        onChange={(v) => update((c) => setNoise(c, key, v === "noise"))}
      />
    </Row>
  );

  const randomReal = () =>
    update((c) =>
      applyRealProfile(c, os, randomRealProfile(os, Math.random, limits)),
    );

  const apply = () => {
    if (!fp) return;
    onApply({
      fingerprint: stringifyFp(fp),
      webrtc_mode: webrtc,
      languages,
    });
    onClose();
  };

  // How unusual the manual hardware claims are among real computers.
  const rareParts: string[] = [];
  if (fp) {
    if (
      gpuManual &&
      gpuShare(os, getString(fp, ["webgl", "renderer"])) < RARE_SHARE
    )
      rareParts.push(t("walnutFp.webglInfo"));
    if (
      screen.width &&
      screen.height &&
      screenShare(os, screen.width, screen.height) < RARE_SHARE
    )
      rareParts.push(t("walnutFp.screen"));
    if (cores && memory && hardwareShare(os, cores, memory) < RARE_SHARE)
      rareParts.push(`${t("walnutFp.cpu")} + ${t("walnutFp.memory")}`);
  }
  const rarity =
    rareParts.length > 0
      ? t("walnutFp.rarityRare", { what: rareParts.join(", ") })
      : t("walnutFp.rarityCommon");

  const summary: Array<[string, string]> = fp
    ? [
        [
          t("walnutFp.platform"),
          os === "windows"
            ? `Windows ${winVersion ?? ""}`.trim()
            : os === "macos"
              ? "macOS"
              : "Linux",
        ],
        [
          t("walnutFp.userAgent"),
          getString(fp, ["userAgent"]) ??
            t("walnutFp.uaRealSummary", { major: major ?? "" }),
        ],
        [
          t("walnutFp.webrtc"),
          webrtc === "auto"
            ? t("walnutFp.real")
            : webrtc === "tcp_only"
              ? t("walnutFp.disableUdp")
              : t("walnutFp.off"),
        ],
        [
          t("walnutFp.canvas"),
          noiseOn(fp, "canvas") ? t("walnutFp.noise") : t("walnutFp.real"),
        ],
        [
          t("walnutFp.webglInfo"),
          gpuManual
            ? `${getString(fp, ["webgl", "vendor"]) ?? ""} — ${gpuName(getString(fp, ["webgl", "renderer"]))}`
            : t("walnutFp.real"),
        ],
        [
          t("walnutFp.webgpu"),
          gpuManual ? t("walnutFp.followsWebgl") : t("walnutFp.real"),
        ],
        [
          t("walnutFp.clientRects"),
          noiseOn(fp, "clientRects") ? t("walnutFp.noise") : t("walnutFp.real"),
        ],
        [
          t("walnutFp.audio"),
          noiseOn(fp, "audio") ? t("walnutFp.noise") : t("walnutFp.real"),
        ],
        [t("walnutFp.rarity"), rarity],
        [t("walnutFp.timezone"), timezone ?? t("walnutFp.auto")],
        [
          t("walnutFp.language"),
          languages.length > 0 ? languages.join(", ") : t("walnutFp.auto"),
        ],
        [
          t("walnutFp.cpu"),
          cores
            ? t("walnutFp.coresValue", { value: cores })
            : t("walnutFp.real"),
        ],
        [
          t("walnutFp.memory"),
          memory
            ? t("walnutFp.memoryValue", { value: memory })
            : t("walnutFp.real"),
        ],
        [
          t("walnutFp.fonts"),
          fontsMode === "real"
            ? t("walnutFp.real")
            : t("walnutFp.fontsCount", {
                count:
                  fontsMode === "manual"
                    ? parseFontText(fontsText).length
                    : (baselineFonts?.length ?? 0),
              }),
        ],
        [
          t("walnutFp.screen"),
          screen.width && screen.height
            ? `${screen.width}×${screen.height}`
            : t("walnutFp.real"),
        ],
        [t("walnutFp.seed"), String(fp.seed ?? "").slice(0, 10) || "—"],
      ]
    : [];

  const osOptions = [
    { value: "windows-11", label: "Windows 11", os: "windows" },
    { value: "windows-10", label: "Windows 10", os: "windows" },
    { value: "macos", label: "macOS", os: "macos" },
    { value: "linux", label: "Linux", os: "linux" },
  ].map((o) => ({
    value: o.value,
    label: o.label,
    off: o.os !== hostOs,
    title: o.os !== hostOs ? t("walnutFp.osHostOnly") : undefined,
  }));
  const osValue =
    os === "windows" ? (winVersion === "10" ? "windows-10" : "windows-11") : os;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[88vh] max-w-5xl flex-col gap-0 p-0">
        <DialogHeader className="px-6 pt-5 pb-3">
          <DialogTitle>{t("walnutFp.title")}</DialogTitle>
          <DialogDescription>{t("walnutFp.description")}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-0 border-t lg:grid-cols-[1fr_320px]">
          <div className="min-h-0 space-y-7 overflow-y-auto px-6 py-5">
            {!fp ? (
              <p className="text-sm text-muted-foreground">
                {t("walnutFp.generating")}
              </p>
            ) : (
              <>
                <Row label={t("walnutFp.os")} hint={t("walnutFp.osHint")}>
                  <Segmented
                    label={t("walnutFp.os")}
                    disabled={readOnly}
                    value={osValue}
                    options={osOptions}
                    onChange={(value) => {
                      if (value === "windows-10") {
                        update((c) => setWindowsVersion(c, "10"));
                      } else if (value === "windows-11") {
                        update((c) => setWindowsVersion(c, "11"));
                      }
                    }}
                  />
                </Row>

                <Row
                  label={t("walnutFp.userAgent")}
                  hint={
                    uaManual
                      ? major !== null &&
                        majorOfUserAgent(getString(fp, ["userAgent"])) !== major
                        ? t("walnutFp.uaMajorWarning", { major })
                        : uaOs !== os
                          ? t("walnutFp.uaOsWarning")
                          : t("walnutFp.uaManualHint")
                      : t("walnutFp.uaAutoHint", { major: major ?? "" })
                  }
                >
                  <Segmented
                    label={t("walnutFp.userAgent")}
                    disabled={readOnly}
                    value={uaManual ? "manual" : "auto"}
                    options={[
                      { value: "auto", label: t("walnutFp.auto") },
                      { value: "manual", label: t("walnutFp.manual") },
                    ]}
                    onChange={(v) =>
                      update((c) =>
                        applyUserAgent(c, os, major, v === "manual"),
                      )
                    }
                  />
                  {uaManual && (
                    <Input
                      value={getString(fp, ["userAgent"]) ?? ""}
                      disabled={readOnly}
                      spellCheck={false}
                      className="font-mono text-xs"
                      onChange={(event) =>
                        update((c) =>
                          setPath(c, ["userAgent"], event.target.value),
                        )
                      }
                      onBlur={() => {
                        if (!getString(fp, ["userAgent"]) && major !== null) {
                          update((c) =>
                            setPath(
                              c,
                              ["userAgent"],
                              chromeUserAgent(os, major),
                            ),
                          );
                        }
                      }}
                    />
                  )}
                </Row>

                <Section title={t("walnutFp.sections.main")}>
                  <Row
                    label={t("walnutFp.webrtc")}
                    hint={t("walnutFp.webrtcHint")}
                  >
                    <Segmented
                      label={t("walnutFp.webrtc")}
                      disabled={readOnly}
                      value={webrtc}
                      options={[
                        { value: "auto", label: t("walnutFp.real") },
                        { value: "tcp_only", label: t("walnutFp.disableUdp") },
                        { value: "block", label: t("walnutFp.off") },
                      ]}
                      onChange={(v) => setWebrtc(v as WebRtcMode)}
                    />
                  </Row>
                  {noiseRow("canvas", t("walnutFp.canvas"))}
                  <Row
                    label={t("walnutFp.webglInfo")}
                    hint={t("walnutFp.gpuHint")}
                  >
                    <Segmented
                      label={t("walnutFp.webglInfo")}
                      disabled={readOnly}
                      value={gpuManual ? "manual" : "real"}
                      options={[
                        { value: "real", label: t("walnutFp.real") },
                        { value: "manual", label: t("walnutFp.manual") },
                      ]}
                      onChange={(v) =>
                        update((c) =>
                          setGpu(c, v === "manual" ? gpuChoices(os)[0] : null),
                        )
                      }
                    />
                    {gpuManual && (
                      <>
                        <Select
                          value={gpu?.id ?? "__custom"}
                          disabled={readOnly}
                          onValueChange={(id) => {
                            const preset = gpuChoices(os).find(
                              (g) => g.id === id,
                            );
                            if (preset) update((c) => setGpu(c, preset));
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {!gpu && (
                              <SelectItem value="__custom" disabled>
                                {gpuName(getString(fp, ["webgl", "renderer"]))}
                              </SelectItem>
                            )}
                            {gpuChoices(os).map((g) => {
                              const share = gpuShare(os, g.webgl.renderer);
                              return (
                                <SelectItem key={g.id} value={g.id}>
                                  {g.label}
                                  {share > 0 ? ` · ${formatShare(share)}` : ""}
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                        <p className="text-[11px] text-muted-foreground">
                          {gpuShare(os, getString(fp, ["webgl", "renderer"])) >
                          0
                            ? t("walnutFp.share", {
                                pct: formatShare(
                                  gpuShare(
                                    os,
                                    getString(fp, ["webgl", "renderer"]),
                                  ),
                                ),
                              })
                            : t("walnutFp.shareUnknown")}
                        </p>
                        <p className="break-all font-mono text-[11px] text-muted-foreground">
                          {getString(fp, ["webgl", "vendor"])} ·{" "}
                          {getString(fp, ["webgl", "renderer"])}
                        </p>
                      </>
                    )}
                  </Row>
                  <Row label={t("walnutFp.webgpu")}>
                    <p className="pt-1.5 text-xs text-muted-foreground">
                      {gpuManual
                        ? t("walnutFp.webgpuFollows")
                        : t("walnutFp.webgpuReal")}
                    </p>
                  </Row>
                  {noiseRow(
                    "clientRects",
                    t("walnutFp.clientRects"),
                    t("walnutFp.clientRectsHint"),
                  )}
                  {noiseRow("audio", t("walnutFp.audio"))}
                  {noiseRow("textMetrics", t("walnutFp.textMetrics"))}
                </Section>

                <Section title={t("walnutFp.sections.general")}>
                  <Row
                    label={t("walnutFp.timezone")}
                    hint={t("walnutFp.timezoneHint")}
                  >
                    <Segmented
                      label={t("walnutFp.timezone")}
                      disabled={readOnly}
                      value={timezone ? "manual" : "auto"}
                      options={[
                        { value: "auto", label: t("walnutFp.auto") },
                        { value: "manual", label: t("walnutFp.manual") },
                      ]}
                      onChange={(v) =>
                        update((c) =>
                          setPath(
                            c,
                            ["timezone"],
                            v === "manual" ? "Europe/London" : undefined,
                          ),
                        )
                      }
                    />
                    {timezone && (
                      <>
                        <Input
                          list="walnut-fp-zones"
                          value={timezone}
                          disabled={readOnly}
                          aria-invalid={!isValidTimezone(timezone)}
                          onChange={(event) =>
                            update((c) =>
                              setPath(c, ["timezone"], event.target.value),
                            )
                          }
                        />
                        <datalist id="walnut-fp-zones">
                          {zones.map((zone) => (
                            <option key={zone} value={zone} />
                          ))}
                        </datalist>
                        {!isValidTimezone(timezone) && (
                          <p className="text-xs text-warning-text">
                            {t("walnutFp.timezoneInvalid")}
                          </p>
                        )}
                      </>
                    )}
                  </Row>
                  <Row
                    label={t("walnutFp.language")}
                    hint={t("walnutFp.languageHint")}
                  >
                    <Segmented
                      label={t("walnutFp.language")}
                      disabled={readOnly}
                      value={languages.length > 0 ? "manual" : "auto"}
                      options={[
                        { value: "auto", label: t("walnutFp.auto") },
                        { value: "manual", label: t("walnutFp.manual") },
                      ]}
                      onChange={(v) =>
                        setLanguagesText(v === "manual" ? "en-US, en" : "")
                      }
                    />
                    {languages.length > 0 && (
                      <Input
                        value={languagesText}
                        disabled={readOnly}
                        placeholder="en-US, en"
                        onChange={(event) =>
                          setLanguagesText(event.target.value)
                        }
                      />
                    )}
                  </Row>
                </Section>

                <Section title={t("walnutFp.sections.hardware")}>
                  <Row label={t("walnutFp.cpu")} hint={t("walnutFp.cpuHint")}>
                    <div className="flex flex-wrap items-center gap-3">
                      <Segmented
                        label={t("walnutFp.cpu")}
                        disabled={readOnly}
                        value={cores ? "manual" : "real"}
                        options={[
                          { value: "real", label: t("walnutFp.real") },
                          { value: "manual", label: t("walnutFp.manual") },
                        ]}
                        onChange={(v) =>
                          update((c) =>
                            setHardware(
                              c,
                              "hardwareConcurrency",
                              v === "manual" ? 8 : undefined,
                            ),
                          )
                        }
                      />
                      {cores ? (
                        <Segmented
                          label={t("walnutFp.cpu")}
                          disabled={readOnly}
                          value={cores}
                          options={CPU_CHOICES.map((n) => ({
                            value: n,
                            label: String(n),
                          }))}
                          onChange={(n) =>
                            update((c) =>
                              setHardware(c, "hardwareConcurrency", n),
                            )
                          }
                        />
                      ) : null}
                    </div>
                  </Row>
                  <Row
                    label={t("walnutFp.memory")}
                    hint={t("walnutFp.memoryHint")}
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <Segmented
                        label={t("walnutFp.memory")}
                        disabled={readOnly}
                        value={memory ? "manual" : "real"}
                        options={[
                          { value: "real", label: t("walnutFp.real") },
                          { value: "manual", label: t("walnutFp.manual") },
                        ]}
                        onChange={(v) =>
                          update((c) =>
                            setHardware(
                              c,
                              "deviceMemory",
                              v === "manual" ? 8 : undefined,
                            ),
                          )
                        }
                      />
                      {memory ? (
                        <Segmented
                          label={t("walnutFp.memory")}
                          disabled={readOnly}
                          value={memory}
                          options={MEMORY_CHOICES.map((n) => ({
                            value: n,
                            label: `${n} GB`,
                          }))}
                          onChange={(n) =>
                            update((c) => setHardware(c, "deviceMemory", n))
                          }
                        />
                      ) : null}
                    </div>
                  </Row>
                  <Row
                    label={t("walnutFp.fonts")}
                    hint={t("walnutFp.fontsHint")}
                  >
                    <Segmented
                      label={t("walnutFp.fonts")}
                      disabled={readOnly}
                      value={fontsMode}
                      options={[
                        { value: "real", label: t("walnutFp.real") },
                        {
                          value: "preset",
                          label: t("walnutFp.fontsPreset"),
                          off: !baselineFonts,
                        },
                        { value: "manual", label: t("walnutFp.manual") },
                      ]}
                      onChange={(mode) => {
                        setFontsMode(mode);
                        if (mode === "real") {
                          update((c) => setPath(c, ["fonts"], undefined));
                        } else if (mode === "preset") {
                          update((c) =>
                            setPath(c, ["fonts"], baselineFonts ?? undefined),
                          );
                          setFontsText((baselineFonts ?? []).join("\n"));
                        } else {
                          const list = parseFontText(fontsText);
                          update((c) =>
                            setPath(
                              c,
                              ["fonts"],
                              list.length > 0 ? list : undefined,
                            ),
                          );
                        }
                      }}
                    />
                    {fontsMode === "manual" && (
                      <Textarea
                        rows={5}
                        value={fontsText}
                        disabled={readOnly}
                        spellCheck={false}
                        className="font-mono text-xs"
                        onChange={(event) => {
                          setFontsText(event.target.value);
                          const list = parseFontText(event.target.value);
                          update((c) =>
                            setPath(
                              c,
                              ["fonts"],
                              list.length > 0 ? list : undefined,
                            ),
                          );
                        }}
                      />
                    )}
                  </Row>
                </Section>

                <Section title={t("walnutFp.sections.screen")}>
                  <Row
                    label={t("walnutFp.screen")}
                    hint={t("walnutFp.screenHint")}
                  >
                    <Segmented
                      label={t("walnutFp.screen")}
                      disabled={readOnly}
                      value={screen.width ? "manual" : "real"}
                      options={[
                        { value: "real", label: t("walnutFp.real") },
                        { value: "manual", label: t("walnutFp.manual") },
                      ]}
                      onChange={(v) =>
                        update((c) =>
                          setScreen(
                            c,
                            os,
                            v === "manual" ? screenPresets(os)[0] : null,
                          ),
                        )
                      }
                    />
                    {screen.width && screen.height ? (
                      <div className="flex flex-wrap gap-1.5">
                        {screenPresets(os).map(([w, h]) => (
                          <Button
                            key={`${w}x${h}`}
                            type="button"
                            size="sm"
                            variant={
                              screen.width === w && screen.height === h
                                ? "default"
                                : "soft"
                            }
                            className="h-7 px-2 text-xs tabular-nums"
                            disabled={readOnly}
                            title={
                              screenShare(os, w, h) > 0
                                ? t("walnutFp.share", {
                                    pct: formatShare(screenShare(os, w, h)),
                                  })
                                : undefined
                            }
                            onClick={() =>
                              update((c) => setScreen(c, os, [w, h]))
                            }
                          >
                            {w}×{h}
                            {screenShare(os, w, h) >= 0.01 && (
                              <span className="ml-1 opacity-60">
                                {formatShare(screenShare(os, w, h))}
                              </span>
                            )}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </Row>
                </Section>

                <p className="flex items-start gap-2 text-xs text-muted-foreground">
                  <LuInfo
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  {t("walnutFp.notApplicable")}
                </p>
              </>
            )}
          </div>

          <aside className="min-h-0 overflow-y-auto border-t bg-foreground/4 px-5 py-5 lg:border-t-0 lg:border-l">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider">
                {t("walnutFp.summary")}
              </h3>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="subtle"
                  className="h-7 gap-1.5 text-xs"
                  disabled={readOnly || !fp}
                  title={t("walnutFp.randomRealHint")}
                  onClick={randomReal}
                >
                  <LuShuffle className="size-3.5" aria-hidden="true" />
                  {t("walnutFp.randomReal")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="subtle"
                  className="h-7 gap-1.5 text-xs"
                  disabled={readOnly || loading}
                  onClick={() => void generate()}
                >
                  <LuDices className="size-3.5" aria-hidden="true" />
                  {t("walnutFp.newFingerprint")}
                </Button>
              </div>
            </div>
            <dl className="grid gap-2 text-xs">
              {summary.map(([label, value]) => (
                <div
                  key={label}
                  className="grid grid-cols-[100px_1fr] gap-2 border-b border-foreground/6 pb-2"
                >
                  <dt className="font-medium">{label}</dt>
                  <dd className="min-w-0 break-words text-muted-foreground">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            {fp && (
              <div className="mt-4 grid gap-1.5" data-slot="studio-audit">
                <p className="text-xs font-semibold">
                  {t("walnut.audit.title")}
                </p>
                {findings.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("walnut.audit.clean")}
                  </p>
                ) : (
                  <ul className="grid gap-1 text-xs">
                    {findings.map((f) => (
                      <li
                        key={`${f.code}-${f.path}`}
                        title={f.detail}
                        className={cn(
                          "flex items-start gap-1.5",
                          f.severity === "warning"
                            ? "text-warning-text"
                            : "text-muted-foreground",
                        )}
                      >
                        {f.severity === "warning" && (
                          <LuTriangleAlert
                            className="mt-0.5 size-3 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {t(`walnut.audit.codes.${f.code}`, {
                            defaultValue: f.code,
                          })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </aside>
        </div>

        <DialogFooter className="border-t px-6 py-3">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button type="button" disabled={readOnly || !fp} onClick={apply}>
            {t("walnutFp.apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
