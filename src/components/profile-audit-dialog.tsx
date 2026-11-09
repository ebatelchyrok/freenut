"use client";

import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCircleAlert,
  LuCircleX,
  LuInfo,
  LuListChecks,
  LuLoaderCircle,
  LuRefreshCw,
  LuShieldCheck,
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
import { translateBackendError } from "@/lib/backend-errors";
import { scoreTone } from "@/lib/leak-check";
import { osLabel } from "@/lib/smart-tags";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

export interface AuditFinding {
  id: string;
  severity: "fail" | "warn" | "info";
  profile_ids: string[];
  params: Record<string, string>;
  fix?: "regenerate" | "assign_proxy" | "pin_fingerprint" | "match_geo" | null;
}

export interface AuditReport {
  profiles_checked: number;
  score: number;
  findings: AuditFinding[];
}

interface ProfileAuditDialogProps {
  open: boolean;
  onClose: () => void;
  /** Select these profiles in the table. */
  onSelectProfiles: (profileIds: string[]) => void;
  /** Run the live leak check on these profiles. */
  onLeakCheck: (profileIds: string[]) => void;
  /** Open proxy assignment for these profiles. */
  onAssignProxy: (profileIds: string[]) => void;
}

const PATCH_FOR_FIX: Record<string, Record<string, unknown>> = {
  regenerate: { new_device: true },
  pin_fingerprint: { randomize_fingerprint_on_launch: false },
  match_geo: { refresh_geo_on_launch: true },
};

/** Readable OS names in finding texts ("windows" → "Windows"). */
function displayParams(params: Record<string, string>): Record<string, string> {
  const out = { ...params };
  if (out.host) out.host = osLabel(out.host);
  if (out.os) out.os = osLabel(out.os);
  return out;
}

function SeverityIcon({ severity }: { severity: AuditFinding["severity"] }) {
  if (severity === "fail")
    return (
      <LuCircleX className="mt-0.5 size-4 shrink-0 text-destructive-text" />
    );
  if (severity === "warn")
    return (
      <LuCircleAlert className="mt-0.5 size-4 shrink-0 text-warning-text" />
    );
  return <LuInfo className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

/**
 * FreeNut antidetect audit: looks at all profiles together for what links
 * them (one device in two profiles, one proxy for many...).
 */
export function ProfileAuditDialog({
  open,
  onClose,
  onSelectProfiles,
  onLeakCheck,
  onAssignProxy,
}: ProfileAuditDialogProps) {
  const { t } = useTranslation();
  const [report, setReport] = useState<AuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [fixing, setFixing] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await invoke<AuditReport>("freenut_audit_profiles"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (open) void load();
    else setReport(null);
  }, [open, load]);

  const fix = async (finding: AuditFinding) => {
    if (!finding.fix) return;
    if (finding.fix === "assign_proxy") {
      onAssignProxy(finding.profile_ids);
      return;
    }
    const patch = PATCH_FOR_FIX[finding.fix];
    if (!patch) return;
    setFixing(finding.id);
    try {
      const changed = await invoke<number>("bulk_update_profiles", {
        profileIds: finding.profile_ids,
        patch,
      });
      showSuccessToast(t("profileAudit.fixed", { count: changed }));
      await load();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setFixing(null);
    }
  };

  const tone = report ? scoreTone(report.score) : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuShieldCheck className="size-5" />
            {t("profileAudit.title")}
          </DialogTitle>
          <DialogDescription>{t("profileAudit.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {loading && !report && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <LuLoaderCircle className="size-4 animate-spin" />
              {t("profileAudit.loading")}
            </div>
          )}
          {report && (
            <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-card/40 px-3 py-2">
              <span
                className={cn(
                  "rounded-md px-2 py-1 text-lg font-semibold tabular-nums",
                  tone === "good" && "bg-success/15 text-success-text",
                  tone === "ok" && "bg-warning/15 text-warning-text",
                  tone === "bad" && "bg-destructive/15 text-destructive-text",
                )}
              >
                {report.score}
              </span>
              <div className="text-sm">
                <div className="font-medium">
                  {tone && t(`profileAudit.verdict.${tone}`)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t("profileAudit.checked", {
                    count: report.profiles_checked,
                  })}
                </div>
              </div>
            </div>
          )}
          {report && report.findings.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {t("profileAudit.clean")}
            </p>
          )}
          {report?.findings.map((finding) => (
            <div
              key={finding.id}
              className="space-y-2 rounded-lg border border-border/60 px-3 py-2"
            >
              <div className="flex items-start gap-2">
                <SeverityIcon severity={finding.severity} />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">
                    {t(`profileAudit.findings.${finding.id}.title`, {
                      ...displayParams(finding.params),
                      defaultValue: finding.id,
                    })}
                  </div>
                  <div className="text-xs break-words text-muted-foreground">
                    {t(`profileAudit.findings.${finding.id}.detail`, {
                      ...displayParams(finding.params),
                      defaultValue: "",
                      interpolation: { escapeValue: false },
                    })}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pl-6">
                {finding.fix && finding.id !== "no_fingerprint" && (
                  <Button
                    size="sm"
                    variant="soft"
                    className="h-7 text-xs"
                    disabled={fixing === finding.id}
                    onClick={() => void fix(finding)}
                  >
                    {fixing === finding.id && (
                      <LuLoaderCircle className="size-3.5 animate-spin" />
                    )}
                    {t(`profileAudit.fix.${finding.fix}`)}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="subtle"
                  className="h-7 gap-1.5 text-xs"
                  onClick={() => {
                    onSelectProfiles(finding.profile_ids);
                    onClose();
                  }}
                >
                  <LuListChecks className="size-3.5" />
                  {t("profileAudit.select", {
                    count: finding.profile_ids.length,
                  })}
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  className="h-7 gap-1.5 text-xs"
                  onClick={() => onLeakCheck(finding.profile_ids.slice(0, 20))}
                >
                  <LuShieldCheck className="size-3.5" />
                  {t("profileAudit.leakCheck")}
                </Button>
              </div>
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => void load()}
            disabled={loading}
            className="gap-1.5"
          >
            <LuRefreshCw className={cn("size-4", loading && "animate-spin")} />
            {t("common.buttons.refresh")}
          </Button>
          <Button onClick={onClose}>{t("common.buttons.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
