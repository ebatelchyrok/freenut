"use client";

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronDown,
  LuChevronRight,
  LuCopy,
  LuFolderOpen,
  LuImage,
  LuPlay,
  LuRotateCcw,
  LuSquare,
  LuTrash2,
} from "react-icons/lu";
import { Badge } from "@/components/ui/badge";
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
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import {
  automationApi,
  type ProfileRun,
  type RunState,
} from "@/lib/automation";
import { buildAutomationAiReport } from "@/lib/automation-ai-report";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

const STATUS_TONE: Record<string, string> = {
  queued: "text-muted-foreground",
  launching: "text-primary",
  running: "text-primary",
  success: "text-success-text",
  completed: "text-success-text",
  failed: "text-destructive-text",
  partial: "text-warning-text",
  cancelled: "text-muted-foreground",
  stopped: "text-muted-foreground",
};

function formatTime(seconds?: number | null): string {
  if (!seconds) return "—";
  return new Date(seconds * 1000).toLocaleTimeString();
}

function duration(from?: number | null, to?: number | null): string {
  if (!from) return "";
  const end = to ?? Date.now() / 1000;
  const total = Math.max(0, Math.round(end - from));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

interface RunsPanelProps {
  runs: RunState[];
  onRunsChange: (runs: RunState[]) => void;
  onPrepareRetry: (run: RunState) => void;
}

export function RunsPanel({
  runs,
  onRunsChange,
  onPrepareRetry,
}: RunsPanelProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);

  const clear = async () => {
    try {
      await automationApi.clearRuns();
      onRunsChange(runs.filter((r) => r.status === "running"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  if (runs.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
        <p className="text-sm font-medium">{t("automation.runs.empty")}</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {t("automation.runs.emptyHint")}
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="gap-2"
          onClick={() => void automationApi.openScreenshots()}
        >
          <LuFolderOpen className="size-4" />
          {t("automation.runs.openScreenshots")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="gap-2"
          onClick={() => void clear()}
        >
          <LuTrash2 className="size-4" />
          {t("automation.runs.clear")}
        </Button>
      </div>
      {runs.map((run) => (
        <RunCard
          key={run.id}
          run={run}
          onPrepareRetry={onPrepareRetry}
          open={expanded === run.id}
          onToggle={() => setExpanded(expanded === run.id ? null : run.id)}
        />
      ))}
    </div>
  );
}

function RunCard({
  run,
  open,
  onToggle,
  onPrepareRetry,
}: {
  run: RunState;
  onPrepareRetry: (run: RunState) => void;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const finished = run.profiles.filter((p) =>
    ["success", "failed", "cancelled", "stopped"].includes(p.status),
  ).length;
  const ok = run.profiles.filter((p) => p.status === "success").length;
  const failed = run.profiles.filter((p) => p.status === "failed").length;
  const percent =
    run.profiles.length > 0 ? (finished / run.profiles.length) * 100 : 0;

  const cancel = async () => {
    try {
      await automationApi.cancelRun(run.id);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center gap-3 px-3 py-2">
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-left"
        >
          {open ? (
            <LuChevronDown className="size-4 shrink-0" />
          ) : (
            <LuChevronRight className="size-4 shrink-0" />
          )}
          <span className="min-w-0 truncate text-sm font-medium">
            {run.scenario_name}
          </span>
          <span
            className={cn("shrink-0 text-xs", STATUS_TONE[run.status] ?? "")}
          >
            {t(`automation.status.${run.status}`)}
          </span>
        </button>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatTime(run.started_at)} ·{" "}
          {duration(run.started_at, run.finished_at)}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {t("automation.runs.summary", {
            ok,
            failed,
            total: run.profiles.length,
          })}
        </span>
        {run.headless && (
          <Badge variant="soft">{t("automation.runs.headless")}</Badge>
        )}
        {run.status !== "running" && failed > 0 && run.scenario_id && (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            title={t("automation.runs.rerunFailedHint")}
            onClick={() => onPrepareRetry(run)}
          >
            <LuRotateCcw className="size-3.5" />
            {t("automation.runs.rerunFailed", { count: failed })}
          </Button>
        )}
        {run.status === "running" && (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            onClick={() => void cancel()}
          >
            <LuSquare className="size-3.5" />
            {t("automation.runs.stop")}
          </Button>
        )}
      </div>
      <div className="px-3 pb-2">
        <Progress value={percent} className="h-1" />
      </div>
      {open && (
        <div className="grid gap-2 border-t p-3">
          {run.profiles.map((profile) => (
            <ProfileRunRow
              key={profile.profile_id}
              profile={profile}
              totalSteps={run.total_steps}
              run={run}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ProfileRunRow({
  profile,
  totalSteps,
  run,
}: {
  profile: ProfileRun;
  totalSteps: number;
  run: RunState;
}) {
  const { t } = useTranslation();
  const [showLogs, setShowLogs] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const reviewId = useId();
  const [loadingReport, setLoadingReport] = useState(false);
  const [resuming, setResuming] = useState(false);
  const lastLog = profile.logs[profile.logs.length - 1];
  const paused = profile.status === "running" && lastLog?.level === "pause";
  const pausedAt = paused ? (lastLog.message.match(/"(.*)"/)?.[1] ?? "") : "";
  const resume = async (step: boolean) => {
    setResuming(true);
    try {
      await automationApi.resumeRun(run.id, profile.profile_id, step);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setResuming(false);
    }
  };
  const prepareReport = async () => {
    setLoadingReport(true);
    let diagnostic = null;
    try {
      diagnostic = await automationApi.getDiagnostic(
        run.id,
        profile.profile_id,
      );
    } catch {
      // Older backends have no diagnostic command; the runner report remains usable.
    }
    let scenario = null;
    try {
      scenario = await automationApi.getScenario(run.scenario_id);
    } catch {
      // A deleted scenario only removes the outline from the report.
    }
    setReport(buildAutomationAiReport(run, profile, diagnostic, scenario));
    setReviewed(false);
    setLoadingReport(false);
    setReportOpen(true);
  };
  const copyReport = async () => {
    try {
      await writeText(report);
      setReportOpen(false);
      showSuccessToast(t("automation.runs.reportCopied"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const vars = Object.entries(profile.variables ?? {});

  const loadPreview = useCallback(
    async (path: string) => {
      if (previews[path]) return;
      try {
        const url = await automationApi.readScreenshot(path);
        setPreviews((prev) => ({ ...prev, [path]: url }));
      } catch (error) {
        showErrorToast(translateBackendError(t, error));
      }
    },
    [previews, t],
  );

  useEffect(() => {
    if (!showLogs) return;
    for (const path of profile.screenshots.slice(-4)) void loadPreview(path);
  }, [showLogs, profile.screenshots, loadPreview]);

  return (
    <div className="rounded-md bg-foreground/[0.03] p-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => setShowLogs(!showLogs)}
        >
          {showLogs ? (
            <LuChevronDown className="size-3.5 shrink-0" />
          ) : (
            <LuChevronRight className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate">{profile.profile_name}</span>
          <span className={cn("text-xs", STATUS_TONE[profile.status] ?? "")}>
            {t(`automation.status.${profile.status}`)}
          </span>
        </button>
        <span className="text-xs text-muted-foreground">
          {t("automation.runs.steps", {
            done: profile.steps_done,
            total: totalSteps,
          })}
        </span>
        {["success", "failed", "cancelled", "stopped"].includes(
          profile.status,
        ) && (
          <Button
            variant={profile.status === "failed" ? "destructive" : "ghost"}
            size="sm"
            className="gap-1.5"
            disabled={loadingReport}
            onClick={() => void prepareReport()}
          >
            <LuCopy className="size-3.5" />
            {t("automation.runs.copyForAi")}
          </Button>
        )}
        {profile.screenshots.length > 0 && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <LuImage className="size-3.5" />
            {profile.screenshots.length}
          </span>
        )}
      </div>
      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
          <DialogHeader>
            <DialogTitle>{t("automation.runs.reportTitle")}</DialogTitle>
            <DialogDescription>
              {t("automation.runs.reportWarning")}
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            {t("automation.runs.reportLimit")}
          </p>
          <Textarea
            aria-label={t("automation.runs.reportTitle")}
            className="min-h-48 flex-1 font-mono text-xs"
            value={report}
            onChange={(event) => {
              setReport(event.target.value);
              setReviewed(false);
            }}
          />
          <label
            htmlFor={reviewId}
            className="flex items-start gap-2 text-sm leading-normal"
          >
            <Checkbox
              id={reviewId}
              checked={reviewed}
              onCheckedChange={(value) => setReviewed(value === true)}
            />
            {t("automation.runs.reportReview")}
          </label>
          <DialogFooter>
            <Button
              disabled={!reviewed || !report.trim()}
              onClick={() => void copyReport()}
            >
              {t("automation.runs.copyForAi")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {profile.current_step && profile.status === "running" && (
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {t("automation.runs.current", { step: profile.current_step })}
        </p>
      )}
      {paused && (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
          <span className="min-w-0 truncate font-medium">
            {t("automation.runs.paused", { step: pausedAt })}
          </span>
          <Button
            size="sm"
            variant="soft"
            className="h-7 gap-1.5"
            disabled={resuming}
            onClick={() => void resume(false)}
          >
            <LuPlay className="size-3.5" />
            {t("automation.runs.continue")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1.5"
            disabled={resuming}
            onClick={() => void resume(true)}
          >
            <LuChevronRight className="size-3.5" />
            {t("automation.runs.nextStep")}
          </Button>
        </div>
      )}
      {profile.error && (
        <p className="mt-1 text-xs break-words text-destructive-text">
          {profile.error}
        </p>
      )}
      {showLogs && (
        <div className="mt-2 grid gap-2">
          {vars.length > 0 && (
            <div className="rounded border bg-background p-2">
              <p className="mb-1 text-xs font-medium">
                {t("automation.runs.variables")}
              </p>
              <div className="grid gap-0.5 font-mono text-[11px]">
                {vars.map(([k, v]) => (
                  <div key={k} className="truncate">
                    <span className="text-muted-foreground">{k}</span> = {v}
                  </div>
                ))}
              </div>
            </div>
          )}
          {profile.screenshots.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {profile.screenshots.slice(-4).map((path) =>
                previews[path] ? (
                  // biome-ignore lint/performance/noImgElement: data URL preview in a desktop app
                  <img
                    key={path}
                    src={previews[path]}
                    alt={path}
                    className="h-24 rounded border object-cover"
                  />
                ) : null,
              )}
            </div>
          )}
          <div className="max-h-56 overflow-y-auto rounded border bg-background p-2 font-mono text-[11px] leading-relaxed">
            {profile.logs.length === 0 ? (
              <span className="text-muted-foreground">
                {t("automation.runs.noLogs")}
              </span>
            ) : (
              profile.logs.map((log, i) => (
                <div
                  key={i}
                  className={cn(
                    "break-words",
                    log.level === "error" && "text-destructive-text",
                    log.level === "warn" && "text-warning-text",
                    log.level === "step" && "text-primary",
                    log.level === "pause" && "font-medium text-foreground",
                  )}
                >
                  <span className="text-muted-foreground">
                    {new Date(log.time).toLocaleTimeString()}
                  </span>{" "}
                  {log.message}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
