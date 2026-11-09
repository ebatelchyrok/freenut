"use client";

import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronDown,
  LuChevronRight,
  LuCookie,
  LuPlay,
  LuRotateCcw,
  LuSave,
  LuSquare,
} from "react-icons/lu";
import { ProfileMultiSelect } from "@/components/profile-multi-select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Textarea } from "@/components/ui/textarea";
import {
  automationApi,
  newStepId,
  RUN_UPDATED_EVENT,
  type RunState,
  type Schedule,
} from "@/lib/automation";
import { translateBackendError } from "@/lib/backend-errors";
import {
  buildRobotRequest,
  buildRobotScenario,
  cookieGain,
  defaultRobotSettings,
  estimateMinutes,
  INTENSITY_PRESETS,
  lines,
  normalizeRobotSettings,
  REGION_PRESETS,
  ROBOT_REGIONS,
  ROBOT_SCENARIO_ID,
  type RobotEngine,
  type RobotIntensity,
  type RobotLabels,
  type RobotRegion,
  type RobotSettings,
} from "@/lib/cookie-robot";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

const SETTINGS_KEY = "freenut.cookieRobot.settings";
const PROFILES_KEY = "freenut.cookieRobot.profiles";
const ENGINES: RobotEngine[] = [
  "google",
  "bing",
  "yandex",
  "duckduckgo",
  "random",
];
const INTENSITIES: RobotIntensity[] = ["light", "normal", "deep", "custom"];

type ScheduleMode = "off" | "interval" | "daily";

function loadSettings(): RobotSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw
      ? normalizeRobotSettings(JSON.parse(raw))
      : defaultRobotSettings();
  } catch {
    return defaultRobotSettings();
  }
}

function loadProfiles(): Set<string> {
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(
      Array.isArray(list) ? list.filter((x) => typeof x === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function isRobotRun(run: RunState): boolean {
  return run.scenario_id === ROBOT_SCENARIO_ID;
}

interface CookieRobotPageProps {
  isOpen: boolean;
  onClose: () => void;
  subPage?: boolean;
  profiles: BrowserProfile[];
}

function Section({
  step,
  title,
  children,
  aside,
}: {
  step: number;
  title: string;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <section className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <span className="grid size-5 place-items-center rounded-full bg-primary/15 text-xs text-primary tabular-nums">
            {step}
          </span>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function NumberField({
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
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        className="h-8 text-sm"
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
      />
    </div>
  );
}

/**
 * The local Cookie Robot: pick profiles, a region and how long — it
 * searches, reads sites and accepts cookie banners in every profile like a
 * person would, and reports how many cookies each one gained.
 */
export function CookieRobotPage({
  isOpen,
  onClose,
  subPage,
  profiles,
}: CookieRobotPageProps) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<RobotSettings>(loadSettings);
  const [selected, setSelected] = useState<Set<string>>(loadProfiles);
  const [runs, setRuns] = useState<RunState[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>("off");
  const [intervalHours, setIntervalHours] = useState(12);
  const [dailyTime, setDailyTime] = useState("10:00");

  const eligible = useMemo(
    () => profiles.filter((p) => p.browser === "camoufox"),
    [profiles],
  );
  const chosen = useMemo(
    () => eligible.filter((p) => selected.has(p.id)).map((p) => p.id),
    [eligible, selected],
  );

  const labels: RobotLabels = useMemo(
    () => ({
      name: t("cookieRobot.scenarioName"),
      cookiesBefore: t("cookieRobot.steps.cookiesBefore"),
      search: t("cookieRobot.steps.search"),
      visit: t("cookieRobot.steps.visit"),
      target: t("cookieRobot.steps.target"),
      cookiesAfter: t("cookieRobot.steps.cookiesAfter"),
      pause: t("cookieRobot.steps.pause"),
    }),
    [t],
  );

  const update = (patch: Partial<RobotSettings>) => {
    setSettings((cur) => {
      const next = normalizeRobotSettings({ ...cur, ...patch });
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // Settings stay for this session.
      }
      return next;
    });
  };

  const changeSelected = (next: Set<string>) => {
    setSelected(next);
    try {
      localStorage.setItem(PROFILES_KEY, JSON.stringify([...next]));
    } catch {
      // Selection stays for this session.
    }
  };

  const loadSchedule = useCallback(async () => {
    try {
      const list = await automationApi.listSchedules();
      const found =
        list.find((s) => s.request.scenario?.id === ROBOT_SCENARIO_ID) ?? null;
      setSchedule(found);
      if (found) {
        setScheduleMode(found.enabled ? found.kind : "off");
        if (found.interval_minutes) {
          setIntervalHours(
            Math.max(1, Math.round(found.interval_minutes / 60)),
          );
        }
        if (found.times[0]) setDailyTime(found.times[0]);
      }
    } catch {
      // Schedules are optional here.
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void automationApi
      .listRuns()
      .then((list) => setRuns(list.filter(isRobotRun)))
      .catch(() => undefined);
    void loadSchedule();
    const unlisten = listen<RunState>(RUN_UPDATED_EVENT, (event) => {
      const run = event.payload;
      if (!isRobotRun(run)) return;
      setRuns((prev) => {
        const index = prev.findIndex((r) => r.id === run.id);
        if (index === -1) return [run, ...prev];
        const next = [...prev];
        next[index] = run;
        return next;
      });
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [isOpen, loadSchedule]);

  const siteCount = lines(settings.sites).length;
  const queryCount = lines(settings.queries).length;
  const minutes = estimateMinutes(settings);
  const waves = Math.max(1, Math.ceil(chosen.length / settings.concurrency));

  const start = async () => {
    if (chosen.length === 0) return;
    setStarting(true);
    try {
      const run = await automationApi.startRun(
        buildRobotRequest(settings, labels, chosen),
      );
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
      setExpanded(run.id);
      showSuccessToast(t("cookieRobot.started", { count: chosen.length }));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setStarting(false);
    }
  };

  const saveAsScenario = async () => {
    try {
      const scenario = buildRobotScenario(settings, labels, newStepId());
      const stored = await automationApi.saveScenario({
        ...scenario,
        name: `${labels.name} · ${t(`cookieRobot.regions.${settings.region}`)}`,
        description: t("cookieRobot.scenarioDescription"),
      });
      showSuccessToast(t("cookieRobot.savedScenario", { name: stored.name }));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const saveSchedule = async () => {
    try {
      if (scheduleMode === "off") {
        if (schedule) await automationApi.deleteSchedule(schedule.id);
        setSchedule(null);
        showSuccessToast(t("cookieRobot.schedule.removed"));
        return;
      }
      if (chosen.length === 0) {
        showErrorToast(t("cookieRobot.noProfiles"));
        return;
      }
      const stored = await automationApi.saveSchedule({
        id: schedule?.id ?? "",
        name: labels.name,
        enabled: true,
        request: buildRobotRequest(settings, labels, chosen),
        kind: scheduleMode,
        interval_minutes:
          scheduleMode === "interval" ? Math.max(1, intervalHours) * 60 : null,
        times: scheduleMode === "daily" ? [dailyTime] : [],
        days: [],
        skip_if_running: true,
      });
      setSchedule(stored);
      showSuccessToast(
        stored.next_run_at
          ? t("cookieRobot.schedule.savedNext", {
              time: new Date(stored.next_run_at).toLocaleString(),
            })
          : t("cookieRobot.schedule.saved"),
      );
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const running = runs.filter((r) => r.status === "running");

  const body = (
    <div className="@container flex min-h-0 w-full flex-1 flex-col">
      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto pr-1 @4xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Section
            step={1}
            title={t("cookieRobot.profiles.title")}
            aside={
              <span className="text-xs text-muted-foreground">
                {t("cookieRobot.profiles.count", {
                  selected: chosen.length,
                  total: eligible.length,
                })}
              </span>
            }
          >
            <ProfileMultiSelect
              profiles={eligible}
              selected={selected}
              onChange={changeSelected}
              idPrefix="cookie-robot"
              listClassName="max-h-44"
            />
          </Section>

          <Section
            step={2}
            title={t("cookieRobot.where.title")}
            aside={
              <Button
                size="sm"
                variant="ghost"
                className="h-7 gap-1.5 text-xs"
                onClick={() => {
                  const preset = REGION_PRESETS[settings.region];
                  update({
                    sites: preset.sites.join("\n"),
                    queries: preset.queries.join("\n"),
                    engine: preset.engine,
                  });
                }}
              >
                <LuRotateCcw className="size-3.5" />
                {t("cookieRobot.where.reset")}
              </Button>
            }
          >
            <div className="grid gap-1.5">
              <Label className="text-xs text-muted-foreground">
                {t("cookieRobot.where.region")}
              </Label>
              <div className="flex flex-wrap gap-1.5">
                {ROBOT_REGIONS.map((region) => (
                  <button
                    key={region}
                    type="button"
                    onClick={() => {
                      const preset = REGION_PRESETS[region as RobotRegion];
                      update({
                        region,
                        sites: preset.sites.join("\n"),
                        queries: preset.queries.join("\n"),
                        engine: preset.engine,
                      });
                    }}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-1 text-xs",
                      settings.region === region
                        ? "border-primary bg-primary/10 font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {t(`cookieRobot.regions.${region}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 @lg:grid-cols-2">
              <div className="grid gap-1">
                <Label
                  htmlFor="robot-sites"
                  className="text-xs text-muted-foreground"
                >
                  {t("cookieRobot.where.sites", { n: siteCount })}
                </Label>
                <Textarea
                  id="robot-sites"
                  rows={7}
                  spellCheck={false}
                  className="font-mono text-xs"
                  value={settings.sites}
                  onChange={(e) => update({ sites: e.target.value })}
                />
              </div>
              <div className="grid gap-1">
                <Label
                  htmlFor="robot-queries"
                  className="text-xs text-muted-foreground"
                >
                  {t("cookieRobot.where.queries", { n: queryCount })}
                </Label>
                <Textarea
                  id="robot-queries"
                  rows={7}
                  className="text-xs"
                  value={settings.queries}
                  onChange={(e) => update({ queries: e.target.value })}
                />
              </div>
            </div>
            <div className="grid gap-1">
              <Label
                htmlFor="robot-target"
                className="text-xs text-muted-foreground"
              >
                {t("cookieRobot.where.target")}
              </Label>
              <Input
                id="robot-target"
                className="h-8 font-mono text-xs"
                placeholder="https://www.facebook.com"
                value={settings.targetSite}
                onChange={(e) => update({ targetSite: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                {t("cookieRobot.where.targetHint")}
              </p>
            </div>
          </Section>

          <Section step={3} title={t("cookieRobot.how.title")}>
            <div className="grid grid-cols-2 gap-1.5 @md:grid-cols-4">
              {INTENSITIES.map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() =>
                    update(
                      level === "custom"
                        ? { intensity: level }
                        : { intensity: level, ...INTENSITY_PRESETS[level] },
                    )
                  }
                  className={cn(
                    "grid cursor-pointer gap-0.5 rounded-lg border px-2.5 py-2 text-left",
                    settings.intensity === level
                      ? "border-primary bg-primary/10"
                      : "hover:bg-accent",
                  )}
                >
                  <span className="text-sm font-medium">
                    {t(`cookieRobot.how.levels.${level}`)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t(`cookieRobot.how.levels.${level}Hint`)}
                  </span>
                </button>
              ))}
            </div>
            {settings.intensity === "custom" && (
              <div className="grid grid-cols-2 gap-3 @md:grid-cols-5">
                <NumberField
                  id="robot-searches"
                  label={t("cookieRobot.how.searches")}
                  value={settings.searches}
                  min={0}
                  max={20}
                  onChange={(searches) => update({ searches })}
                />
                <NumberField
                  id="robot-visits"
                  label={t("cookieRobot.how.visits")}
                  value={settings.visits}
                  min={0}
                  max={50}
                  onChange={(visits) => update({ visits })}
                />
                <NumberField
                  id="robot-clicks"
                  label={t("cookieRobot.how.clicks")}
                  value={settings.clicks}
                  min={0}
                  max={10}
                  onChange={(clicks) => update({ clicks })}
                />
                <NumberField
                  id="robot-min"
                  label={t("cookieRobot.how.minSeconds")}
                  value={settings.minSeconds}
                  min={3}
                  max={600}
                  onChange={(minSeconds) => update({ minSeconds })}
                />
                <NumberField
                  id="robot-max"
                  label={t("cookieRobot.how.maxSeconds")}
                  value={settings.maxSeconds}
                  min={3}
                  max={900}
                  onChange={(maxSeconds) => update({ maxSeconds })}
                />
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {t("cookieRobot.how.summary", {
                searches: settings.searches,
                visits: settings.visits,
                clicks: settings.clicks,
                min: settings.minSeconds,
                max: settings.maxSeconds,
              })}
            </p>
          </Section>

          <Section step={4} title={t("cookieRobot.options.title")}>
            <div className="grid gap-3 @md:grid-cols-2">
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">
                  {t("cookieRobot.options.engine")}
                </Label>
                <Select
                  value={settings.engine}
                  onValueChange={(engine) =>
                    update({ engine: engine as RobotEngine })
                  }
                >
                  <SelectTrigger className="h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ENGINES.map((engine) => (
                      <SelectItem key={engine} value={engine}>
                        {t(`cookieRobot.engines.${engine}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <NumberField
                id="robot-concurrency"
                label={t("cookieRobot.options.concurrency")}
                value={settings.concurrency}
                min={1}
                max={20}
                onChange={(concurrency) => update({ concurrency })}
              />
            </div>
            <div className="grid gap-2 @md:grid-cols-3">
              {(
                [
                  ["acceptCookies", "acceptCookies"],
                  ["headless", "headless"],
                  ["closeBrowser", "closeBrowser"],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="flex items-center gap-2">
                  <Checkbox
                    id={`robot-${key}`}
                    checked={settings[key]}
                    onCheckedChange={(v) => update({ [key]: v === true })}
                  />
                  <Label
                    htmlFor={`robot-${key}`}
                    className="cursor-pointer text-sm font-normal"
                  >
                    {t(`cookieRobot.options.${label}`)}
                  </Label>
                </div>
              ))}
            </div>
          </Section>

          <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-background/95 p-3 backdrop-blur">
            <Button
              className="gap-2"
              disabled={chosen.length === 0 || starting}
              onClick={() => void start()}
            >
              <LuPlay className="size-4" />
              {t("cookieRobot.start", { count: chosen.length })}
            </Button>
            <Button
              variant="soft"
              className="gap-2"
              onClick={() => void saveAsScenario()}
            >
              <LuSave className="size-4" />
              {t("cookieRobot.saveScenario")}
            </Button>
            <p className="min-w-40 flex-1 text-xs text-muted-foreground">
              {chosen.length === 0
                ? t("cookieRobot.noProfiles")
                : t("cookieRobot.estimate", {
                    minutes,
                    total: minutes * waves,
                  })}
            </p>
          </div>
        </div>

        <div className="grid content-start gap-4">
          <section className="grid gap-3 rounded-xl border bg-card p-4">
            <h3 className="text-sm font-semibold">
              {t("cookieRobot.schedule.title")}
            </h3>
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">
                  {t("cookieRobot.schedule.mode")}
                </Label>
                <Select
                  value={scheduleMode}
                  onValueChange={(v) => setScheduleMode(v as ScheduleMode)}
                >
                  <SelectTrigger className="h-8 w-44 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">
                      {t("cookieRobot.schedule.off")}
                    </SelectItem>
                    <SelectItem value="interval">
                      {t("cookieRobot.schedule.interval")}
                    </SelectItem>
                    <SelectItem value="daily">
                      {t("cookieRobot.schedule.daily")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {scheduleMode === "interval" && (
                <NumberField
                  id="robot-interval"
                  label={t("cookieRobot.schedule.hours")}
                  value={intervalHours}
                  min={1}
                  max={168}
                  onChange={setIntervalHours}
                />
              )}
              {scheduleMode === "daily" && (
                <div className="grid gap-1">
                  <Label
                    htmlFor="robot-time"
                    className="text-xs text-muted-foreground"
                  >
                    {t("cookieRobot.schedule.time")}
                  </Label>
                  <Input
                    id="robot-time"
                    type="time"
                    className="h-8 w-32 text-sm"
                    value={dailyTime}
                    onChange={(e) => setDailyTime(e.target.value)}
                  />
                </div>
              )}
              <Button
                size="sm"
                variant="soft"
                onClick={() => void saveSchedule()}
              >
                {t("cookieRobot.schedule.save")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {schedule?.enabled && schedule.next_run_at
                ? t("cookieRobot.schedule.next", {
                    time: new Date(schedule.next_run_at).toLocaleString(),
                    count: schedule.request.profile_ids.length,
                  })
                : t("cookieRobot.schedule.hint")}
            </p>
          </section>

          <section className="grid gap-3 rounded-xl border bg-card p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {t("cookieRobot.history.title")}
              </h3>
              {running.length > 0 && (
                <span className="text-xs text-primary">
                  {t("cookieRobot.history.running", { count: running.length })}
                </span>
              )}
            </div>
            {runs.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <span className="grid size-10 place-items-center rounded-2xl bg-foreground/5 text-muted-foreground">
                  <LuCookie className="size-5" />
                </span>
                <p className="max-w-xs text-xs text-muted-foreground">
                  {t("cookieRobot.history.empty")}
                </p>
              </div>
            ) : (
              <div className="grid gap-2">
                {runs.slice(0, 15).map((run) => {
                  const done = run.profiles.filter(
                    (p) =>
                      p.status !== "queued" &&
                      p.status !== "launching" &&
                      p.status !== "running",
                  ).length;
                  const ok = run.profiles.filter(
                    (p) => p.status === "success",
                  ).length;
                  const gains = run.profiles
                    .map((p) => cookieGain(p.variables))
                    .filter((g) => g !== null);
                  const gained = gains.reduce(
                    (sum, g) => sum + Math.max(0, g.after - g.before),
                    0,
                  );
                  const open = expanded === run.id;
                  return (
                    <div key={run.id} className="rounded-lg border">
                      <div className="flex items-center gap-2 px-3 py-2">
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                          onClick={() => setExpanded(open ? null : run.id)}
                        >
                          {open ? (
                            <LuChevronDown className="size-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <LuChevronRight className="size-4 shrink-0 text-muted-foreground" />
                          )}
                          <span className="grid min-w-0">
                            <span className="truncate text-sm">
                              {new Date(run.started_at * 1000).toLocaleString()}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {run.status === "running"
                                ? t("cookieRobot.history.progress", {
                                    done,
                                    total: run.profiles.length,
                                  })
                                : t("cookieRobot.history.result", {
                                    ok,
                                    total: run.profiles.length,
                                    cookies: gained,
                                  })}
                            </span>
                          </span>
                        </button>
                        {run.status === "running" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 gap-1.5 text-xs"
                            onClick={() =>
                              void automationApi
                                .cancelRun(run.id)
                                .catch((error) =>
                                  showErrorToast(
                                    translateBackendError(t, error),
                                  ),
                                )
                            }
                          >
                            <LuSquare className="size-3 fill-current" />
                            {t("cookieRobot.history.stop")}
                          </Button>
                        )}
                      </div>
                      {run.status === "running" && (
                        <Progress
                          value={
                            run.profiles.length
                              ? (done / run.profiles.length) * 100
                              : 0
                          }
                          className="mx-3 mb-2 h-1 w-auto"
                        />
                      )}
                      {open && (
                        <div className="grid gap-1 border-t px-3 py-2">
                          {run.profiles.map((p) => {
                            const gain = cookieGain(p.variables);
                            const last = p.logs[p.logs.length - 1];
                            return (
                              <div
                                key={p.profile_id}
                                className="grid gap-0.5 py-1 text-xs"
                              >
                                <div className="flex items-center gap-2">
                                  <span className="min-w-0 flex-1 truncate font-medium">
                                    {p.profile_name}
                                  </span>
                                  {gain && (
                                    <span className="text-muted-foreground tabular-nums">
                                      🍪 {gain.before} → {gain.after}
                                      {gain.after > gain.before &&
                                        ` (+${gain.after - gain.before})`}
                                    </span>
                                  )}
                                  <span
                                    className={cn(
                                      p.status === "success" &&
                                        "text-success-text",
                                      p.status === "failed" &&
                                        "text-destructive-text",
                                      (p.status === "running" ||
                                        p.status === "launching") &&
                                        "text-primary",
                                    )}
                                  >
                                    {t(`automation.status.${p.status}`)}
                                  </span>
                                </div>
                                {(p.error ||
                                  (p.status === "running" && last)) && (
                                  <span className="truncate text-muted-foreground">
                                    {p.error ?? last?.message}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {t("cookieRobot.history.hint")}
            </p>
          </section>
        </div>
      </div>
    </div>
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose} subPage={subPage}>
      <DialogContent className="flex max-h-[85vh] max-w-[min(80rem,calc(100%-4rem))] flex-col">
        {!subPage && (
          <DialogHeader>
            <DialogTitle>{t("cookieRobot.title")}</DialogTitle>
            <DialogDescription>
              {t("cookieRobot.description")}
            </DialogDescription>
          </DialogHeader>
        )}
        {subPage && (
          <p className="mb-3 text-sm text-muted-foreground">
            {t("cookieRobot.description")}
          </p>
        )}
        {body}
      </DialogContent>
    </Dialog>
  );
}
