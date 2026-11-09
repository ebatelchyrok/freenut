"use client";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCircleAlert,
  LuCircleCheck,
  LuHammer,
  LuInfo,
  LuTriangleAlert,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyToClipboard } from "@/components/ui/copy-to-clipboard";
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
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WalnutLocator } from "@/components/walnut-locator";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast } from "@/lib/toast-utils";
import {
  formatDuration,
  type WalnutBuildInfo,
  type WalnutBuildProfile,
  type WalnutBuildState,
  type WalnutBuildVersion,
  walnutBuildErrorKey,
} from "@/lib/walnut-build";

interface WalnutBuildDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called when a build finished and the new version is on disk. */
  onInstalled?: () => void;
}

export function WalnutBuildDialog({
  isOpen,
  onClose,
  onInstalled,
}: WalnutBuildDialogProps) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<WalnutBuildInfo | null>(null);
  const [state, setState] = useState<WalnutBuildState | null>(null);
  const [profile, setProfile] = useState<WalnutBuildProfile>("lean");
  const [version, setVersion] = useState<WalnutBuildVersion>("auto");
  const [workDir, setWorkDir] = useState("");
  const [keepSources, setKeepSources] = useState(true);
  const [jobs, setJobs] = useState("");
  const followLog = useRef(true);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  const loadInfo = useCallback(async () => {
    try {
      setInfo(
        await invoke<WalnutBuildInfo>("walnut_build_info", {
          workDir: workDir.trim() || null,
          profile,
        }),
      );
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  }, [workDir, profile, t]);

  useEffect(() => {
    if (!isOpen) return;
    void invoke<WalnutBuildState>("get_walnut_build_state").then(setState);
    const unlisten = listen("walnut-build", () => {
      void invoke<WalnutBuildState>("get_walnut_build_state").then((next) => {
        setState((prev) => {
          if (
            prev?.running &&
            !next.running &&
            next.done &&
            !next.done.dry_run
          ) {
            onInstalled?.();
          }
          return next;
        });
      });
    });
    return () => {
      void unlisten.then((u) => {
        u();
      });
    };
  }, [isOpen, onInstalled]);

  useEffect(() => {
    if (isOpen && !state?.running) void loadInfo();
  }, [isOpen, state?.running, loadInfo]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new log entries trigger scrolling
  useEffect(() => {
    const el = logRef.current;
    if (el && followLog.current) el.scrollTop = el.scrollHeight;
  }, [state?.log]);

  const start = async (dryRun: boolean) => {
    followLog.current = true;
    setBusy(true);
    try {
      await invoke("start_walnut_build", {
        options: {
          version,
          profile,
          workDir: workDir.trim() || null,
          keepSources,
          jobs: jobs.trim() ? Number(jobs) : null,
          dryRun,
        },
      });
      setState(await invoke<WalnutBuildState>("get_walnut_build_state"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    await invoke("cancel_walnut_build");
  };

  const running = state?.running ?? false;
  const blocking = info?.problems?.filter((p) => p.severity === "error") ?? [];
  const jobsValid =
    !jobs.trim() ||
    (/^\d+$/.test(jobs) && Number(jobs) >= 1 && Number(jobs) <= 256);
  const canStart =
    !!info &&
    !info.pythonMissing &&
    blocking.length === 0 &&
    !busy &&
    jobsValid;
  const finished = !running && (state?.done || state?.error);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuHammer className="size-4" aria-hidden="true" />
            {t("walnutBuild.title")}
          </DialogTitle>
          <DialogDescription>{t("walnutBuild.description")}</DialogDescription>
        </DialogHeader>
        <WalnutLocator
          onChange={(next) => {
            if (next.installs.length > 0) onInstalled?.();
          }}
        />

        {running && state && (
          <div className="space-y-3" role="status" aria-live="polite">
            <div className="flex items-baseline justify-between text-sm">
              <span className="font-medium">
                {t(`walnutBuild.stages.${state.stage}`, {
                  defaultValue: state.stage,
                })}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {state.pct.toFixed(1)}%
                {state.detail ? ` · ${state.detail}` : ""}
              </span>
            </div>
            <Progress value={state.pct} />
            {state.resolved && (
              <p className="text-xs text-muted-foreground">
                {t("walnutBuild.building", {
                  version: state.resolved.chromium,
                })}
              </p>
            )}
            <pre
              ref={logRef}
              onScroll={(event) => {
                const el = event.currentTarget;
                followLog.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 32;
              }}
              className="max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-snug"
            >
              {state.log.slice(-60).join("\n")}
            </pre>
            <p className="text-xs text-muted-foreground">
              {t("walnutBuild.backgroundHint")}
            </p>
          </div>
        )}

        {!running && finished && state && (
          <div className="space-y-3" role="status">
            {state.done ? (
              <div className="flex items-start gap-2 text-sm">
                <LuCircleCheck
                  className="mt-0.5 size-4 text-success-text"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="font-medium">
                    {state.done.dry_run
                      ? t("walnutBuild.dryRunOk", {
                          version: state.done.version,
                        })
                      : t("walnutBuild.installed", {
                          version: state.done.version,
                        })}
                  </p>
                  {state.done.report?.rejected?.map((r) => (
                    <p key={r.uc_tag} className="text-xs text-muted-foreground">
                      {t("walnutBuild.rejected", {
                        version: r.uc_tag,
                        reason: r.reason,
                      })}
                    </p>
                  ))}
                  {(state.done.report?.skipped?.length ?? 0) > 0 && (
                    <p className="text-xs text-warning-text">
                      {t("walnutBuild.skippedPatches", {
                        names: state.done.report?.skipped
                          ?.map((s) => s.name)
                          .join(", "),
                      })}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-2 text-sm text-destructive-text">
                <LuCircleAlert
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {t(walnutBuildErrorKey(state.error?.code))}
                  </p>
                  {state.error?.message && (
                    <CopyToClipboard
                      text={state.error.message}
                      aria-label={t("common.aria.copy")}
                    />
                  )}
                  <pre className="max-h-64 select-text overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
                    {state.error?.message}
                  </pre>
                </div>
              </div>
            )}
            {state.warnings.length > 0 && (
              <details className="text-xs text-muted-foreground">
                <summary>
                  {t("walnutBuild.warnings", { count: state.warnings.length })}
                </summary>
                <ul className="mt-1 list-disc pl-4">
                  {state.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {!running && info && (
          <div className="space-y-3">
            {info.pythonMissing ? (
              <p className="flex items-start gap-2 text-sm text-destructive-text">
                <LuCircleAlert
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                {t("backendErrors.walnutBuildPythonMissing")}
              </p>
            ) : (
              <>
                {info.host && (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border p-3 text-xs">
                    <dt className="text-muted-foreground">
                      {t("walnutBuild.host.cpu")}
                    </dt>
                    <dd>{info.host.cpus}</dd>
                    <dt className="text-muted-foreground">
                      {t("walnutBuild.host.memory")}
                    </dt>
                    <dd>
                      {(info.host.ram_mb / 1024).toFixed(1)} GB
                      {info.host.swap_mb > 0
                        ? ` + ${(info.host.swap_mb / 1024).toFixed(1)} GB swap`
                        : ""}
                    </dd>
                    <dt className="text-muted-foreground">
                      {t("walnutBuild.host.disk")}
                    </dt>
                    <dd>
                      {info.host.disk_free_gb} GB / {info.min_disk_gb} GB
                    </dd>
                    <dt className="text-muted-foreground">
                      {t("walnutBuild.host.estimate")}
                    </dt>
                    <dd>
                      ~{formatDuration(info.estimate_hours ?? 0)} (
                      {t("walnutBuild.host.jobs", { count: info.jobs })})
                    </dd>
                  </dl>
                )}
                {info.pythonDownloadMb ? (
                  <p className="flex items-start gap-2 text-xs text-muted-foreground">
                    <LuInfo
                      className="mt-0.5 size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    {t("walnutBuild.pythonDownload", {
                      mb: info.pythonDownloadMb,
                    })}
                  </p>
                ) : null}
                {info.problems?.map((p) => (
                  <p
                    key={`${p.code}-${p.detail}`}
                    className={`flex items-start gap-2 text-xs ${p.severity === "error" ? "text-destructive-text" : "text-warning-text"}`}
                  >
                    {p.severity === "error" ? (
                      <LuCircleAlert
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <LuTriangleAlert
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span>
                      {t(`walnutBuild.problems.${p.code}`, {
                        defaultValue: p.code,
                      })}
                      {p.detail ? ` — ${p.detail}` : ""}
                    </span>
                  </p>
                ))}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="walnut-build-version">
                      {t("walnutBuild.version.label")}
                    </Label>
                    <Select
                      value={version}
                      onValueChange={(v) => setVersion(v as WalnutBuildVersion)}
                    >
                      <SelectTrigger
                        id="walnut-build-version"
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">
                          {t("walnutBuild.version.auto")}
                        </SelectItem>
                        <SelectItem value="pinned">
                          {t("walnutBuild.version.pinned", {
                            version: info.pinned?.chromium ?? "",
                          })}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="walnut-build-profile">
                      {t("walnutBuild.profile.label")}
                    </Label>
                    <Select
                      value={profile}
                      onValueChange={(v) => setProfile(v as WalnutBuildProfile)}
                    >
                      <SelectTrigger
                        id="walnut-build-profile"
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="lean">
                          {t("walnutBuild.profile.lean")}
                        </SelectItem>
                        <SelectItem value="official">
                          {t("walnutBuild.profile.official")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="walnut-build-dir">
                    {t("walnutBuild.workDir.label")}
                  </Label>
                  <Input
                    id="walnut-build-dir"
                    value={workDir}
                    onChange={(e) => setWorkDir(e.target.value)}
                    placeholder={info.workDir ?? ""}
                    spellCheck={false}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("walnutBuild.workDir.hint")}
                  </p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="walnut-build-jobs">
                    {t("walnutBuild.jobsLabel")}
                  </Label>
                  <Input
                    id="walnut-build-jobs"
                    type="number"
                    min={1}
                    max={256}
                    step={1}
                    value={jobs}
                    onChange={(event) => setJobs(event.target.value)}
                    placeholder={info.jobs ? String(info.jobs) : ""}
                    aria-invalid={!jobsValid}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("walnutBuild.jobsHint")}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="walnut-build-keep"
                    checked={keepSources}
                    onCheckedChange={(v) => setKeepSources(v === true)}
                  />
                  <Label htmlFor="walnut-build-keep" className="text-xs">
                    {t("walnutBuild.keepSources")}
                  </Label>
                </div>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          {running ? (
            <Button variant="destructive" onClick={() => void cancel()}>
              {t("walnutBuild.cancel")}
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                {t("common.buttons.close")}
              </Button>
              <Button
                variant="outline"
                disabled={!canStart}
                onClick={() => void start(true)}
              >
                {t("walnutBuild.checkOnly")}
              </Button>
              <Button disabled={!canStart} onClick={() => void start(false)}>
                {t("walnutBuild.start")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
