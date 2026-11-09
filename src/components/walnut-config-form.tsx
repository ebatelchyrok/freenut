"use client";

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuDices, LuInfo, LuSlidersHorizontal } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { WalnutFingerprintStudio } from "@/components/walnut-fingerprint-studio";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { WalnutConfig, WebRtcMode } from "@/types";

const WEBRTC_MODES: WebRtcMode[] = ["auto", "tcp_only", "block"];

/** Phone personas; ids match `engines/walnut/fingerprint/mobile-devices.json`. */
const MOBILE_MODELS: { id: string; label: string }[] = [
  { id: "iphone-13", label: "iPhone 13" },
  { id: "iphone-14", label: "iPhone 14" },
  { id: "iphone-15", label: "iPhone 15" },
  { id: "iphone-15-pro", label: "iPhone 15 Pro" },
  { id: "iphone-16", label: "iPhone 16" },
  { id: "iphone-16-pro", label: "iPhone 16 Pro" },
  { id: "pixel-7", label: "Google Pixel 7" },
  { id: "pixel-8", label: "Google Pixel 8" },
  { id: "galaxy-s23", label: "Samsung Galaxy S23" },
  { id: "galaxy-s24", label: "Samsung Galaxy S24" },
];

/** New Walnut profiles: the backend fills in everything else. */
export function defaultWalnutConfig(): WalnutConfig {
  return {};
}

/** "de-DE, de" -> ["de-DE", "de"]; the backend checks and normalizes. */
export function parseLanguageList(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((language) => language.trim())
    .filter(Boolean);
}

/** One switch per line; blank lines are dropped. */
export function parseLaunchArgs(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

interface DeviceSummary {
  cores?: number;
  memory?: number;
  seed?: string;
  timezone?: string;
}

function summarize(fingerprint: string | undefined): DeviceSummary | null {
  if (!fingerprint) return null;
  try {
    const parsed = JSON.parse(fingerprint) as {
      seed?: string;
      timezone?: string;
      navigator?: { hardwareConcurrency?: number; deviceMemory?: number };
    };
    return {
      cores: parsed.navigator?.hardwareConcurrency,
      memory: parsed.navigator?.deviceMemory,
      seed: parsed.seed,
      timezone: parsed.timezone,
    };
  } catch {
    return null;
  }
}

interface WalnutConfigFormProps {
  config: WalnutConfig;
  onConfigChange: (key: keyof WalnutConfig, value: unknown) => void;
  readOnly?: boolean;
  /** Installed Walnut version, passed to the sample generator. */
  version?: string;
  className?: string;
}

/**
 * Walnut renders with this computer's GPU, fonts and screen, so the settings
 * here are the ones that differ between two real machines of the same kind,
 * plus network posture and launch options.
 */
interface AuditFinding {
  severity: "warning" | "info";
  code: string;
  path: string;
  detail: string;
}

export function WalnutConfigForm({
  config,
  onConfigChange,
  readOnly = false,
  version,
  className,
}: WalnutConfigFormProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const [isGenerating, setIsGenerating] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  // Free text while typing; the lists are stored on blur.
  const [languagesText, setLanguagesText] = useState(
    (config.languages ?? []).join(", "),
  );
  const [argsText, setArgsText] = useState(
    (config.launch_args ?? []).join("\n"),
  );
  const languagesKey = (config.languages ?? []).join(",");
  const argsKey = (config.launch_args ?? []).join("\n");
  useEffect(() => {
    setLanguagesText(languagesKey.split(",").filter(Boolean).join(", "));
  }, [languagesKey]);
  useEffect(() => {
    setArgsText(argsKey);
  }, [argsKey]);

  const device = useMemo(
    () => summarize(config.fingerprint),
    [config.fingerprint],
  );

  const [findings, setFindings] = useState<AuditFinding[]>([]);
  useEffect(() => {
    if (!config.fingerprint) {
      setFindings([]);
      return;
    }
    let cancelled = false;
    invoke<AuditFinding[]>("audit_walnut_fingerprint", {
      fingerprint: config.fingerprint,
    })
      .then((result) => {
        if (!cancelled) setFindings(result);
      })
      .catch(() => {
        if (!cancelled) setFindings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [config.fingerprint]);

  const newDevice = async () => {
    setIsGenerating(true);
    try {
      const sample = await invoke<{ fingerprint: string }>(
        "generate_sample_fingerprint",
        { browser: "walnut", version: version ?? "", configJson: "{}" },
      );
      onConfigChange("fingerprint", sample.fingerprint);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setIsGenerating(false);
    }
  };

  const toggle = (
    key: keyof WalnutConfig,
    checked: boolean,
    label: string,
    hint?: string,
  ) => (
    <div className="flex items-start gap-3">
      <Checkbox
        id={`${idPrefix}-${key}`}
        checked={checked}
        disabled={readOnly}
        onCheckedChange={(value) => onConfigChange(key, value === true)}
      />
      <div className="grid gap-0.5">
        <Label htmlFor={`${idPrefix}-${key}`} className="cursor-pointer">
          {label}
        </Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );

  return (
    <div className={cn("space-y-5", className)}>
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <LuInfo className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {t("walnut.hostBound")}
      </p>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <Label className="text-xs">{t("walnut.device")}</Label>
          <div className="flex gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="soft"
              className="h-7 gap-1.5 rounded-md text-xs"
              onClick={() => setStudioOpen(true)}
            >
              <LuSlidersHorizontal className="size-3.5" aria-hidden="true" />
              {t("walnutFp.open")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="soft"
              className="h-7 gap-1.5 rounded-md text-xs"
              disabled={readOnly || isGenerating}
              onClick={() => void newDevice()}
            >
              <LuDices className="size-3.5" aria-hidden="true" />
              {t("walnut.newDevice")}
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {device
            ? [
                device.cores
                  ? t("walnut.cores", { value: device.cores })
                  : null,
                device.memory
                  ? t("walnut.memory", { value: device.memory })
                  : null,
                device.timezone ?? null,
                device.seed
                  ? t("walnut.seed", { seed: device.seed.slice(0, 8) })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : t("walnut.deviceAuto")}
        </p>
        {config.fingerprint && (
          <div className="space-y-1" data-slot="walnut-audit">
            <p className="text-xs font-medium">{t("walnut.audit.title")}</p>
            {findings.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("walnut.audit.clean")}
              </p>
            ) : (
              <ul className="space-y-0.5 text-xs">
                {findings.slice(0, 6).map((f) => (
                  <li
                    key={`${f.code}-${f.path}`}
                    title={f.detail}
                    className={
                      f.severity === "warning"
                        ? "text-warning-text"
                        : "text-muted-foreground"
                    }
                  >
                    {t(`walnut.audit.codes.${f.code}`, {
                      defaultValue: f.code,
                    })}
                  </li>
                ))}
                {findings.length > 6 && (
                  <li className="text-muted-foreground">
                    {t("walnut.audit.more", { count: findings.length - 6 })}
                  </li>
                )}
              </ul>
            )}
          </div>
        )}
        {toggle(
          "randomize_fingerprint_on_launch",
          config.randomize_fingerprint_on_launch === true,
          t("walnut.randomize"),
          t("walnut.randomizeHint"),
        )}
      </div>

      <div className="space-y-3">
        {toggle(
          "refresh_geo_on_launch",
          config.refresh_geo_on_launch !== false,
          t("walnut.refreshGeo"),
          t("walnut.refreshGeoHint"),
        )}
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-languages`} className="text-xs">
            {t("walnut.languages")}
          </Label>
          <Input
            id={`${idPrefix}-languages`}
            value={languagesText}
            disabled={readOnly}
            placeholder={t("walnut.languagesPlaceholder")}
            onChange={(event) => setLanguagesText(event.target.value)}
            onBlur={() =>
              onConfigChange("languages", parseLanguageList(languagesText))
            }
          />
          <p className="text-xs text-muted-foreground">
            {t("walnut.languagesHint")}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-webrtc`} className="text-xs">
          {t("fingerprint.webrtcModeLabel")}
        </Label>
        <Select
          value={config.webrtc_mode ?? "auto"}
          onValueChange={(value: WebRtcMode) =>
            onConfigChange("webrtc_mode", value)
          }
          disabled={readOnly}
        >
          <SelectTrigger id={`${idPrefix}-webrtc`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WEBRTC_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {t(`fingerprint.webrtcMode.${mode}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t("walnut.webrtcHint")}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-mobile`} className="text-xs">
          {t("walnut.mobileDevice")}
        </Label>
        <Select
          value={config.mobile_device ?? "off"}
          onValueChange={(value: string) =>
            onConfigChange("mobile_device", value === "off" ? undefined : value)
          }
          disabled={readOnly}
        >
          <SelectTrigger id={`${idPrefix}-mobile`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">{t("walnut.mobileOff")}</SelectItem>
            <SelectItem value="iphone">{t("walnut.mobileIphone")}</SelectItem>
            <SelectItem value="android">{t("walnut.mobileAndroid")}</SelectItem>
            {MOBILE_MODELS.map((model) => (
              <SelectItem key={model.id} value={model.id}>
                {model.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t("walnut.mobileHint")}
        </p>
      </div>

      <div className="space-y-3">
        {toggle(
          "block_images",
          config.block_images === true,
          t("walnut.blockImages"),
        )}
        {toggle(
          "do_not_track",
          config.do_not_track === true,
          t("walnut.doNotTrack"),
          t("walnut.doNotTrackHint"),
        )}
        {toggle(
          "restore_session",
          config.restore_session === true,
          t("walnut.restoreSession"),
          t("walnut.restoreSessionHint"),
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-args`} className="text-xs">
          {t("walnut.launchArgs")}
        </Label>
        <Textarea
          id={`${idPrefix}-args`}
          value={argsText}
          disabled={readOnly}
          rows={3}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder="--force-dark-mode"
          onChange={(event) => setArgsText(event.target.value)}
          onBlur={() =>
            onConfigChange("launch_args", parseLaunchArgs(argsText))
          }
        />
        <p className="text-xs text-muted-foreground">
          {t("walnut.launchArgsHint")}
        </p>
      </div>

      <WalnutFingerprintStudio
        isOpen={studioOpen}
        onClose={() => setStudioOpen(false)}
        config={config}
        version={version}
        readOnly={readOnly}
        onApply={(result) => {
          onConfigChange("fingerprint", result.fingerprint);
          onConfigChange("webrtc_mode", result.webrtc_mode);
          onConfigChange("languages", result.languages);
        }}
      />
    </div>
  );
}
