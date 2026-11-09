"use client";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronDown,
  LuChevronRight,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleX,
  LuFingerprint,
  LuGlobe,
  LuInfo,
  LuLoaderCircle,
  LuRefreshCw,
  LuShieldCheck,
  LuWifiOff,
} from "react-icons/lu";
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
import { Progress } from "@/components/ui/progress";
import {
  automationApi,
  type ProfileRun,
  RUN_UPDATED_EVENT,
  type RunState,
} from "@/lib/automation";
import { translateBackendError } from "@/lib/backend-errors";
import {
  fixesOf,
  LEAK_REPORT_VAR,
  type LeakFix,
  type LeakItem,
  type LeakReport,
  leakCheckScenario,
  parseLeakReport,
  type ScoreTone,
  saveLeakScore,
  scoreTone,
  sortLeakItems,
} from "@/lib/leak-check";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

interface LeakCheckDialogProps {
  /** Profiles to check; null closes the dialog. */
  profileIds: string[] | null;
  profiles: BrowserProfile[];
  onClose: () => void;
  /** Open the fingerprint editor of one profile. */
  onOpenFingerprint?: (profile: BrowserProfile) => void;
}

const TONE_CLASS: Record<ScoreTone, string> = {
  good: "bg-success/15 text-success-text",
  ok: "bg-warning/15 text-warning-text",
  bad: "bg-destructive/15 text-destructive-text",
};

function StatusIcon({ status }: { status: LeakItem["status"] }) {
  switch (status) {
    case "pass":
      return (
        <LuCircleCheck className="mt-0.5 size-4 shrink-0 text-success-text" />
      );
    case "warn":
      return (
        <LuCircleAlert className="mt-0.5 size-4 shrink-0 text-warning-text" />
      );
    case "fail":
      return (
        <LuCircleX className="mt-0.5 size-4 shrink-0 text-destructive-text" />
      );
    default:
      return (
        <LuInfo className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      );
  }
}

/** The sentence key for one result: `leakCheck.items.<id>.<status>`. */
function detailKey(item: LeakItem): string {
  const base = `leakCheck.items.${item.id}`;
  if (item.id === "webrtc" && item.status === "pass" && item.params.state) {
    return `${base}.pass_${item.params.state}`;
  }
  if (item.id === "webgl" && item.status === "warn") {
    return `${base}.off`;
  }
  return `${base}.${item.status}`;
}

const FIX_ICON: Record<LeakFix, typeof LuGlobe> = {
  block_webrtc: LuWifiOff,
  match_geo: LuGlobe,
  fingerprint: LuFingerprint,
  relaunch: LuRefreshCw,
};

/**
 * FreeNut leak check: launches each profile, opens a page and compares what
 * the page sees with the profile's claims and its exit IP.
 */
export function LeakCheckDialog({
  profileIds,
  profiles,
  onClose,
  onOpenFingerprint,
}: LeakCheckDialogProps) {
  const { t } = useTranslation();
  const [url, setUrl] = useState("");
  const [run, setRun] = useState<RunState | null>(null);
  const [starting, setStarting] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showPassed, setShowPassed] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);
  const savedFor = useRef(new Set<string>());
  const open = profileIds !== null;
  const ids = profileIds ?? [];

  useEffect(() => {
    if (!open) {
      setRun(null);
      setExpanded(null);
      setStarting(false);
      setShowPassed(false);
      savedFor.current = new Set();
    }
  }, [open]);

  const runId = run?.id;
  useEffect(() => {
    if (!runId) return;
    const unlisten = listen<RunState>(RUN_UPDATED_EVENT, (event) => {
      if (event.payload.id === runId) setRun(event.payload);
    });
    // Events can be missed while the listener registers: poll as well.
    const timer = window.setInterval(() => {
      void automationApi
        .getRun(runId)
        .then((state) => setRun(state))
        .catch(() => undefined);
    }, 2500);
    return () => {
      window.clearInterval(timer);
      void unlisten.then((off) => off());
    };
  }, [runId]);

  const reports = useMemo(() => {
    const out = new Map<string, LeakReport>();
    for (const p of run?.profiles ?? []) {
      const report = parseLeakReport(p.variables?.[LEAK_REPORT_VAR]);
      if (report) out.set(p.profile_id, report);
    }
    return out;
  }, [run]);

  // Remember each new score for the table and the smart tags.
  useEffect(() => {
    for (const [profileId, report] of reports) {
      const key = `${run?.id}:${profileId}`;
      if (savedFor.current.has(key)) continue;
      savedFor.current.add(key);
      saveLeakScore(profileId, report);
    }
    if (reports.size === 1 && expanded === null) {
      setExpanded([...reports.keys()][0] ?? null);
    }
  }, [reports, run?.id, expanded]);

  const start = useCallback(async () => {
    if (ids.length === 0) return;
    setStarting(true);
    setExpanded(null);
    try {
      const state = await automationApi.startRun({
        scenario: leakCheckScenario(t("leakCheck.title"), url),
        profile_ids: ids,
        concurrency: Math.min(3, ids.length),
        close_browser: true,
      });
      setRun(state);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setStarting(false);
    }
  }, [ids, t, url]);

  const finished = run?.finished_at != null;
  const total = run?.profiles.length ?? 0;
  const done =
    run?.profiles.filter((p) =>
      ["success", "failed", "cancelled", "stopped"].includes(p.status),
    ).length ?? 0;

  const applyFix = async (profileId: string, fix: LeakFix) => {
    const profile = profiles.find((p) => p.id === profileId);
    if (fix === "fingerprint") {
      if (profile && onOpenFingerprint) onOpenFingerprint(profile);
      return;
    }
    if (fix === "relaunch") {
      await start();
      return;
    }
    setFixing(`${profileId}:${fix}`);
    try {
      const patch =
        fix === "block_webrtc"
          ? { webrtc_mode: "block" }
          : { refresh_geo_on_launch: true };
      await invoke<number>("bulk_update_profiles", {
        profileIds: [profileId],
        patch,
      });
      showSuccessToast(t(`leakCheck.fixed.${fix}`));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setFixing(null);
    }
  };

  const cancel = async () => {
    if (run && !finished) {
      try {
        await automationApi.cancelRun(run.id);
      } catch {
        // Already over.
      }
    }
  };

  const profileRow = (p: ProfileRun) => {
    const report = reports.get(p.profile_id);
    const isOpen = expanded === p.profile_id;
    const busy = ["queued", "launching", "running"].includes(p.status);
    const tone = report ? scoreTone(report.score) : null;
    const items = report
      ? sortLeakItems(report.items).filter(
          (item) => showPassed || item.status !== "pass",
        )
      : [];
    const problems = report
      ? report.items.filter((i) => i.status === "fail" || i.status === "warn")
          .length
      : 0;
    return (
      <div
        key={p.profile_id}
        className="rounded-lg border border-border/60 bg-card/40"
      >
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-2 text-left"
          onClick={() => setExpanded(isOpen ? null : p.profile_id)}
          disabled={!report}
        >
          {report ? (
            isOpen ? (
              <LuChevronDown className="size-3.5 shrink-0" />
            ) : (
              <LuChevronRight className="size-3.5 shrink-0" />
            )
          ) : busy ? (
            <LuLoaderCircle className="size-3.5 shrink-0 animate-spin" />
          ) : (
            <LuCircleX className="size-3.5 shrink-0 text-destructive-text" />
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {p.profile_name}
          </span>
          {report && (
            <span className="text-xs text-muted-foreground">
              {problems === 0
                ? t("leakCheck.noProblems")
                : t("leakCheck.problems", { count: problems })}
            </span>
          )}
          {report && tone && (
            <span
              className={cn(
                "rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums",
                TONE_CLASS[tone],
              )}
            >
              {report.score}/100
            </span>
          )}
          {!report && (
            <span className="text-xs text-muted-foreground">
              {busy
                ? t(`leakCheck.status.${p.status}`)
                : p.error || t("leakCheck.status.failed")}
            </span>
          )}
        </button>
        {report && isOpen && (
          <div className="space-y-2 border-t border-border/50 px-3 py-2">
            <p className="text-xs text-muted-foreground">
              {tone && t(`leakCheck.verdict.${tone}`)}
              {report.exit_ip &&
                ` · ${t("leakCheck.exit", {
                  ip: report.exit_ip,
                  country: report.exit_country ?? "?",
                })}`}
            </p>
            <ul className="space-y-1.5">
              {items.map((item) => (
                <li
                  key={`${item.id}-${item.status}`}
                  className="flex items-start gap-2 text-xs"
                >
                  <StatusIcon status={item.status} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {t(`leakCheck.items.${item.id}.title`, {
                        defaultValue: item.id,
                      })}
                    </div>
                    <div className="break-words text-muted-foreground">
                      {t(detailKey(item), {
                        ...item.params,
                        defaultValue: Object.entries(item.params)
                          .map(([k, v]) => `${k}: ${v}`)
                          .join(" · "),
                        interpolation: { escapeValue: false },
                      })}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {fixesOf(report).map((fix) => {
                const Icon = FIX_ICON[fix];
                return (
                  <Button
                    key={fix}
                    size="sm"
                    variant="soft"
                    className="h-7 gap-1.5 text-xs"
                    disabled={
                      fixing === `${p.profile_id}:${fix}` ||
                      (fix === "fingerprint" && !onOpenFingerprint)
                    }
                    onClick={() => void applyFix(p.profile_id, fix)}
                  >
                    <Icon className="size-3.5" />
                    {t(`leakCheck.fix.${fix}`)}
                  </Button>
                );
              })}
              <button
                type="button"
                className="ml-auto text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => setShowPassed((v) => !v)}
              >
                {showPassed
                  ? t("leakCheck.hidePassed")
                  : t("leakCheck.showPassed")}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuShieldCheck className="size-5" />
            {t("leakCheck.title")}
          </DialogTitle>
          <DialogDescription>
            {t("leakCheck.description", { count: ids.length })}
          </DialogDescription>
        </DialogHeader>

        {!run ? (
          <div className="space-y-3 text-sm">
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              <li>{t("leakCheck.checks.network")}</li>
              <li>{t("leakCheck.checks.geo")}</li>
              <li>{t("leakCheck.checks.device")}</li>
              <li>{t("leakCheck.checks.automation")}</li>
            </ul>
            <div className="space-y-1">
              <label
                htmlFor="leak-check-url"
                className="text-xs text-muted-foreground"
              >
                {t("leakCheck.urlLabel")}
              </label>
              <Input
                id="leak-check-url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("leakCheck.privacyNote")}
            </p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            <div className="flex items-center gap-3">
              <Progress
                value={total ? (done / total) * 100 : 0}
                className="h-1.5 flex-1"
              />
              <span className="text-xs text-muted-foreground tabular-nums">
                {done}/{total}
              </span>
            </div>
            {run.profiles.map(profileRow)}
          </div>
        )}

        <DialogFooter>
          {run && !finished && (
            <Button variant="ghost" onClick={() => void cancel()}>
              {t("common.buttons.stop")}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t("common.buttons.close")}
          </Button>
          {(!run || finished) && (
            <Button
              onClick={() => void start()}
              disabled={starting || ids.length === 0}
              className="gap-1.5"
            >
              {starting ? (
                <LuLoaderCircle className="size-4 animate-spin" />
              ) : run ? (
                <LuRefreshCw className="size-4" />
              ) : (
                <LuShieldCheck className="size-4" />
              )}
              {run ? t("leakCheck.again") : t("leakCheck.start")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
