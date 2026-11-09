"use client";

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuCalendarClock, LuDownload, LuPlay, LuSearch } from "react-icons/lu";
import { WEEKDAYS } from "@/components/automation/schedules-panel";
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
import {
  automationApi,
  parseAutomationData,
  type RunRequest,
  type RunState,
  type Scenario,
  type ScheduleKind,
} from "@/lib/automation";
import { parseAutomationVariables } from "@/lib/automation-data";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { googleSheetCsvUrl, xlsxToCsv } from "@/lib/xlsx-read";
import type { BrowserProfile } from "@/types";

const DIAGNOSTICS_KEY = "freenut.automation.collectDiagnostics";

interface RunDialogProps {
  isOpen: boolean;
  onClose: () => void;
  scenario: Scenario | null;
  profiles: BrowserProfile[];
  initialProfiles?: string[];
  initialHeadless?: boolean;
  initialConcurrency?: number;
  /** 1-based top-level block to start from ("Run from this block"). */
  initialStartStep?: number;
  onStarted: (run: RunState) => void;
  /** Called after the run was saved as a schedule instead of started. */
  onScheduled?: () => void;
}

/**
 * Picks the profiles a scenario runs in and how: like Dolphin{anty}'s
 * "run scenario" window — parallel threads, headless, a CSV of per-profile
 * data and extra variables.
 */
export function RunScenarioDialog({
  isOpen,
  onClose,
  scenario,
  profiles,
  initialProfiles,
  initialHeadless,
  initialConcurrency,
  initialStartStep,
  onStarted,
  onScheduled,
}: RunDialogProps) {
  const { t } = useTranslation();
  const eligible = useMemo(
    () =>
      profiles.filter(
        (p) => p.browser === "camoufox" || p.browser === "walnut",
      ),
    [profiles],
  );
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialProfiles ?? []),
  );
  const [query, setQuery] = useState("");
  const [concurrency, setConcurrency] = useState(initialConcurrency ?? 3);
  const [headless, setHeadless] = useState(initialHeadless ?? false);
  const [stepMode, setStepMode] = useState(false);
  const [collectDiagnostics, setCollectDiagnostics] = useState(() => {
    try {
      return window.localStorage.getItem(DIAGNOSTICS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        DIAGNOSTICS_KEY,
        collectDiagnostics ? "1" : "0",
      );
    } catch {
      // Storage disabled: the choice lasts until the dialog closes.
    }
  }, [collectDiagnostics]);
  const [closeBrowser, setCloseBrowser] = useState(true);
  const [staggerSec, setStaggerSec] = useState(1);
  const [startStep, setStartStep] = useState(initialStartStep ?? 1);
  const [dataText, setDataText] = useState("");
  const [varsText, setVarsText] = useState("");
  const [starting, setStarting] = useState(false);
  const [storageAcknowledged, setStorageAcknowledged] = useState(false);
  const [retryAcknowledged, setRetryAcknowledged] = useState(false);
  const [fileError, setFileError] = useState(false);
  const [sheetUrl, setSheetUrl] = useState("");
  const [sheetLoading, setSheetLoading] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  // FreeNut: save the same run as a local schedule instead of starting it.
  const [scheduleOn, setScheduleOn] = useState(false);
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>("interval");
  const [intervalMin, setIntervalMin] = useState(60);
  const [timesText, setTimesText] = useState("09:00");
  const [days, setDays] = useState<Set<number>>(new Set());

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return eligible;
    return eligible.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [eligible, query]);

  const data = useMemo(() => parseAutomationData(dataText), [dataText]);
  const loadSheet = async () => {
    const url = googleSheetCsvUrl(sheetUrl);
    if (!url) {
      setSheetError(t("automation.run.sheetInvalid"));
      return;
    }
    setSheetLoading(true);
    setSheetError(null);
    try {
      const csv = await invoke<string>("automation_fetch_sheet_csv", { url });
      setDataText(csv);
      setFileError(false);
      setStorageAcknowledged(false);
    } catch (error) {
      setSheetError(
        t("automation.run.sheetError", {
          error: translateBackendError(t, error),
        }),
      );
    } finally {
      setSheetLoading(false);
    }
  };
  const extraVars = useMemo(
    () => parseAutomationVariables(varsText),
    [varsText],
  );
  const dataRows = data.rows;
  const selectedProfiles = useMemo(
    () => eligible.filter((profile) => selected.has(profile.id)),
    [eligible, selected],
  );
  const insufficientRows =
    dataRows.length > 0 && dataRows.length < selectedProfiles.length;
  const excessRows =
    dataRows.length > selectedProfiles.length && selectedProfiles.length > 0;
  const hasScheduledData =
    scheduleOn && (dataText.trim() !== "" || varsText.trim() !== "");
  const canStart =
    Boolean(scenario) &&
    selectedProfiles.length > 0 &&
    !starting &&
    !fileError &&
    !data.error &&
    !extraVars.error &&
    !insufficientRows &&
    (!hasScheduledData || storageAcknowledged) &&
    (!initialProfiles || retryAcknowledged);
  const allVisibleSelected =
    visible.length > 0 && visible.every((p) => selected.has(p.id));

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const buildRequest = (scenarioId: string): RunRequest => ({
    scenario_id: scenarioId,
    // Keep the order the user sees, so CSV row N goes to the Nth profile.
    profile_ids: selectedProfiles.map((p) => p.id),
    concurrency: Math.max(1, Math.min(50, concurrency || 1)),
    headless,
    close_browser: closeBrowser,
    collect_diagnostics: !scheduleOn && collectDiagnostics,
    stagger_ms: Math.max(0, Math.round(staggerSec * 1000)),
    start_step: Math.max(0, Math.round(startStep || 1) - 1),
    step_mode: !scheduleOn && stepMode,
    variables: extraVars.variables,
    data_rows: dataRows,
  });

  const start = async () => {
    if (!scenario || !canStart) return;
    setStarting(true);
    try {
      if (scheduleOn) {
        await automationApi.saveSchedule({
          id: "",
          name: scenario.name,
          enabled: true,
          request: buildRequest(scenario.id),
          kind: scheduleKind,
          interval_minutes: Math.max(1, Math.round(intervalMin || 1)),
          times: timesText
            .split(/[\s,;]+/)
            .map((v) => v.trim())
            .filter(Boolean),
          days: [...days].sort(),
          skip_if_running: true,
        });
        showSuccessToast(t("automation.schedules.saved"));
        onScheduled?.();
        onClose();
        return;
      }
      const run = await automationApi.startRun(buildRequest(scenario.id));
      onStarted(run);
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>
            {t("automation.run.title", { name: scenario?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {t("automation.run.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto pr-1">
          {initialProfiles && (
            <div className="flex items-start gap-2 rounded-md border border-warning/50 p-3 text-sm">
              <Checkbox
                id="automation-retry-ack"
                checked={retryAcknowledged}
                onCheckedChange={(v) => setRetryAcknowledged(v === true)}
              />
              <Label
                htmlFor="automation-retry-ack"
                className="font-normal leading-normal"
              >
                {t("automation.run.retryWarning", {
                  missing: initialProfiles.filter(
                    (id) => !eligible.some((p) => p.id === id),
                  ).length,
                })}
              </Label>
            </div>
          )}
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label>
                {t("automation.run.profiles", {
                  selected: selectedProfiles.length,
                  total: eligible.length,
                })}
              </Label>
              <Button
                variant="ghost"
                size="sm"
                disabled={visible.length === 0}
                onClick={() => {
                  setSelected((prev) => {
                    const next = new Set(prev);
                    for (const p of visible) {
                      if (allVisibleSelected) next.delete(p.id);
                      else next.add(p.id);
                    }
                    return next;
                  });
                }}
              >
                {allVisibleSelected
                  ? t("automation.run.deselectAll")
                  : t("automation.run.selectAll")}
              </Button>
            </div>
            <div className="relative">
              <LuSearch className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("automation.run.searchProfiles")}
                className="pl-8"
              />
            </div>
            <div className="max-h-56 overflow-y-auto rounded-md border">
              {eligible.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">
                  {t("automation.run.noCamoufoxProfiles")}
                </p>
              ) : (
                visible.map((profile) => (
                  <div
                    key={profile.id}
                    className="flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
                  >
                    <Checkbox
                      id={`automation-run-${profile.id}`}
                      checked={selected.has(profile.id)}
                      onCheckedChange={(v) => toggle(profile.id, v === true)}
                    />
                    <label
                      htmlFor={`automation-run-${profile.id}`}
                      className="min-w-0 flex-1 cursor-pointer truncate"
                    >
                      {profile.name}
                    </label>
                    {profile.process_id ? (
                      <span className="text-xs text-success-text">
                        {t("automation.run.running")}
                      </span>
                    ) : null}
                  </div>
                ))
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("automation.run.onlyCamoufox")}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label
                htmlFor="automation-concurrency"
                className="leading-normal"
              >
                {t("automation.run.concurrency")}
              </Label>
              <Input
                id="automation-concurrency"
                type="number"
                min={1}
                max={50}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="automation-stagger" className="leading-normal">
                {t("automation.run.stagger")}
              </Label>
              <Input
                id="automation-stagger"
                type="number"
                min={0}
                step={0.5}
                value={staggerSec}
                onChange={(e) => setStaggerSec(Number(e.target.value))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="automation-start-step" className="leading-normal">
                {t("automation.run.startStep")}
              </Label>
              <Input
                id="automation-start-step"
                type="number"
                min={1}
                step={1}
                max={Math.max(1, scenario?.steps.length ?? 1)}
                value={startStep}
                onChange={(e) => setStartStep(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="grid gap-2">
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="automation-run-step-mode"
                checked={stepMode && !scheduleOn}
                disabled={scheduleOn}
                onCheckedChange={(v) => setStepMode(v === true)}
              />
              <Label
                htmlFor="automation-run-step-mode"
                className="font-normal leading-normal"
              >
                {t("automation.run.stepMode")}
              </Label>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="automation-run-headless"
                checked={headless}
                onCheckedChange={(v) => setHeadless(v === true)}
              />
              <Label
                htmlFor="automation-run-headless"
                className="font-normal leading-normal"
              >
                {t("automation.run.headless")}
              </Label>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="automation-run-close"
                checked={closeBrowser}
                onCheckedChange={(v) => setCloseBrowser(v === true)}
              />
              <Label
                htmlFor="automation-run-close"
                className="font-normal leading-normal"
              >
                {t("automation.run.closeBrowser")}
              </Label>
            </div>
          </div>

          {!scheduleOn && (
            <div className="rounded-md border p-3">
              <div className="flex items-start gap-2 text-sm">
                <Checkbox
                  id="automation-run-diagnostics"
                  checked={collectDiagnostics}
                  onCheckedChange={(v) => setCollectDiagnostics(v === true)}
                />
                <Label
                  htmlFor="automation-run-diagnostics"
                  className="font-normal leading-normal"
                >
                  {t("automation.run.collectDiagnostics")}
                </Label>
              </div>
              <p className="mt-2 text-xs leading-normal text-muted-foreground">
                {t("automation.run.collectDiagnosticsHint")}
              </p>
            </div>
          )}

          <div className="grid gap-2 rounded-md border p-3">
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="automation-run-schedule"
                checked={scheduleOn}
                onCheckedChange={(v) => setScheduleOn(v === true)}
              />
              <Label
                htmlFor="automation-run-schedule"
                className="font-normal leading-normal"
              >
                {t("automation.schedules.toggle")}
              </Label>
            </div>
            {scheduleOn && (
              <div className="grid gap-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Select
                    value={scheduleKind}
                    onValueChange={(v) => setScheduleKind(v as ScheduleKind)}
                  >
                    <SelectTrigger className="w-48">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="interval">
                        {t("automation.schedules.kindInterval")}
                      </SelectItem>
                      <SelectItem value="daily">
                        {t("automation.schedules.kindDaily")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  {scheduleKind === "interval" ? (
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={1}
                        className="w-24"
                        aria-label={t("automation.schedules.minutes")}
                        value={intervalMin}
                        onChange={(e) => setIntervalMin(Number(e.target.value))}
                      />
                      <span className="text-muted-foreground">
                        {t("automation.schedules.minutes")}
                      </span>
                    </div>
                  ) : (
                    <Input
                      className="w-56"
                      aria-label={t("automation.schedules.times")}
                      placeholder="09:00, 18:30"
                      value={timesText}
                      onChange={(e) => setTimesText(e.target.value)}
                    />
                  )}
                </div>
                {scheduleKind === "daily" && (
                  <div className="flex flex-wrap gap-1">
                    {WEEKDAYS.map((d) => (
                      <Button
                        key={d}
                        type="button"
                        size="sm"
                        variant={days.has(d) ? "default" : "outline"}
                        onClick={() =>
                          setDays((prev) => {
                            const next = new Set(prev);
                            if (next.has(d)) next.delete(d);
                            else next.add(d);
                            return next;
                          })
                        }
                      >
                        {t(`automation.schedules.weekdays.${d}`)}
                      </Button>
                    ))}
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  {t("automation.schedules.toggleHint")}
                </p>
              </div>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="automation-data" className="leading-normal">
              {t("automation.run.data")}
            </Label>
            <Textarea
              id="automation-data"
              value={dataText}
              onChange={(e) => {
                setDataText(e.target.value);
                setFileError(false);
                setStorageAcknowledged(false);
              }}
              placeholder={"login,password\nuser1,secret1\nuser2,secret2"}
              className="min-h-20 font-mono text-xs"
            />
            <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {t("automation.run.loadDataFile")}
              <input
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="max-w-full text-xs"
                onChange={async (event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  const isXlsx = /\.xlsx$/i.test(file.name);
                  if (file.size > (isXlsx ? 10 : 2) * 1024 * 1024) {
                    setFileError(true);
                    return;
                  }
                  try {
                    setDataText(
                      isXlsx
                        ? await xlsxToCsv(await file.arrayBuffer())
                        : await file.text(),
                    );
                    setSheetError(null);
                    setFileError(false);
                    setStorageAcknowledged(false);
                  } catch {
                    setFileError(true);
                  }
                }}
              />
            </label>
            <div className="flex items-center gap-2">
              <Input
                aria-label={t("automation.run.sheetUrl")}
                value={sheetUrl}
                onChange={(e) => {
                  setSheetUrl(e.target.value);
                  setSheetError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void loadSheet();
                  }
                }}
                placeholder={t("automation.run.sheetPlaceholder")}
                className="h-8 min-w-0 flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={sheetLoading || sheetUrl.trim() === ""}
                onClick={() => void loadSheet()}
              >
                <LuDownload className="size-3.5" />
                {t("automation.run.loadSheet")}
              </Button>
            </div>
            {sheetError && (
              <p role="alert" className="text-xs text-destructive">
                {sheetError}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {dataRows.length > 0
                ? t("automation.run.dataParsed", {
                    rows: dataRows.length,
                    columns: data.columns.join(", "),
                  })
                : t("automation.run.dataHint", { example: "{{column}}" })}
            </p>
            {fileError && (
              <p role="alert" className="text-xs text-destructive">
                {t("automation.run.dataFileError")}
              </p>
            )}
            {data.error && (
              <p role="alert" className="text-xs text-destructive">
                {t(`automation.run.dataErrors.${data.error}`, {
                  row: data.errorRow ?? "",
                })}
              </p>
            )}
            {excessRows && (
              <p className="text-xs text-muted-foreground">
                {t("automation.run.dataExtra", {
                  count: dataRows.length - selectedProfiles.length,
                })}
              </p>
            )}
            {dataRows.length > 0 &&
              selectedProfiles.length > 0 &&
              !data.error && (
                <p className="text-xs text-muted-foreground">
                  {t("automation.run.dataMapping", {
                    mapping: selectedProfiles
                      .slice(0, Math.min(3, dataRows.length))
                      .map((p, i) => `${i + 1} → ${p.name}`)
                      .join(" · "),
                  })}
                  {selectedProfiles.length > 3 ? " …" : ""}
                </p>
              )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="automation-vars" className="leading-normal">
              {t("automation.run.variables")}
            </Label>
            <Textarea
              id="automation-vars"
              value={varsText}
              onChange={(e) => {
                setVarsText(e.target.value);
                setStorageAcknowledged(false);
              }}
              placeholder={"query=antidetect browser\nurl=https://example.com"}
              className="min-h-16 font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              {t("automation.run.variablesHint")}
            </p>
            {extraVars.error && (
              <p role="alert" className="text-xs text-destructive">
                {t(`automation.run.variableErrors.${extraVars.error}`, {
                  line: extraVars.errorLine,
                })}
              </p>
            )}
          </div>
          {hasScheduledData && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 p-3 text-sm">
              <Checkbox
                id="automation-storage-ack"
                checked={storageAcknowledged}
                onCheckedChange={(v) => setStorageAcknowledged(v === true)}
              />
              <Label
                htmlFor="automation-storage-ack"
                className="font-normal leading-normal"
              >
                {t("automation.run.storageWarning")}
              </Label>
            </div>
          )}
        </div>

        {insufficientRows && (
          <p role="alert" className="text-xs text-destructive">
            {t("automation.run.dataTooFew", {
              rows: dataRows.length,
              profiles: selectedProfiles.length,
            })}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button
            disabled={!canStart}
            onClick={() => void start()}
            className="gap-2"
          >
            {scheduleOn ? (
              <LuCalendarClock className="size-4" />
            ) : (
              <LuPlay className="size-4" />
            )}
            {scheduleOn
              ? t("automation.schedules.save")
              : t("automation.run.start", { count: selectedProfiles.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
