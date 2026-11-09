"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuBell,
  LuCalendarClock,
  LuPlay,
  LuSend,
  LuTrash2,
} from "react-icons/lu";
import { AnimatedSwitch } from "@/components/ui/animated-switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  automationApi,
  type NotifySettings,
  type NotifyWhen,
  type Scenario,
  type Schedule,
} from "@/lib/automation";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

function formatTime(ms?: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function describeSchedule(
  schedule: Pick<Schedule, "kind" | "interval_minutes" | "times" | "days">,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (schedule.kind === "interval") {
    return t("automation.schedules.everyMinutes", {
      count: schedule.interval_minutes ?? 60,
    });
  }
  const days =
    schedule.days.length === 0 || schedule.days.length === 7
      ? t("automation.schedules.everyDay")
      : schedule.days
          .map((d) => t(`automation.schedules.weekdays.${d}`))
          .join(", ");
  return `${days} · ${schedule.times.join(", ")}`;
}

function NotifyCard() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<NotifySettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void automationApi
      .getNotifySettings()
      .then(setSettings)
      .catch((e: unknown) => showErrorToast(translateBackendError(t, e)));
  }, [t]);

  if (!settings) return null;
  const update = (patch: Partial<NotifySettings>) =>
    setSettings({ ...settings, ...patch });

  const save = async () => {
    setSaving(true);
    try {
      await automationApi.saveNotifySettings(settings);
      showSuccessToast(t("automation.notify.saved"));
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    try {
      await automationApi.testNotify(settings);
      showSuccessToast(t("automation.notify.testSent"));
    } catch (e) {
      showErrorToast(t("automation.notify.testFailed"), {
        description: translateBackendError(t, e),
      });
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <LuBell className="size-4" aria-hidden="true" />
        {t("automation.notify.title")}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("automation.notify.description")}
      </p>
      <div className="grid gap-3 @lg:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="notify-token">
            {t("automation.notify.botToken")}
          </Label>
          <Input
            id="notify-token"
            type="password"
            autoComplete="off"
            placeholder="123456:ABC-DEF…"
            value={settings.telegram_bot_token}
            onChange={(e) => update({ telegram_bot_token: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="notify-chat">{t("automation.notify.chatId")}</Label>
          <Input
            id="notify-chat"
            placeholder="123456789"
            value={settings.telegram_chat_id}
            onChange={(e) => update({ telegram_chat_id: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="notify-webhook">
            {t("automation.notify.webhook")}
          </Label>
          <Input
            id="notify-webhook"
            placeholder="https://discord.com/api/webhooks/…"
            value={settings.webhook_url}
            onChange={(e) => update({ webhook_url: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label>{t("automation.notify.when")}</Label>
          <Select
            value={settings.notify_on}
            onValueChange={(v) => update({ notify_on: v as NotifyWhen })}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["all", "problems", "off"] as const).map((when) => (
                <SelectItem key={when} value={when}>
                  {t(`automation.notify.whenOptions.${when}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("automation.notify.telegramHint")}
      </p>
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => void test()}
        >
          <LuSend className="size-4" />
          {t("automation.notify.test")}
        </Button>
        <Button size="sm" disabled={saving} onClick={() => void save()}>
          {t("common.buttons.save")}
        </Button>
      </div>
    </div>
  );
}

interface SchedulesPanelProps {
  scenarios: Scenario[];
  refreshKey: number;
}

/** Local timetables for scenarios, plus where run reports go. */
export function SchedulesPanel({ scenarios, refreshKey }: SchedulesPanelProps) {
  const { t } = useTranslation();
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      setSchedules(await automationApi.listSchedules());
      setLoadError(null);
    } catch (e) {
      setLoadError(translateBackendError(t, e));
    } finally {
      setLoaded(true);
    }
  }, [t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey reloads after a schedule is added elsewhere
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load, refreshKey]);

  const scenarioName = (schedule: Schedule) =>
    scenarios.find((s) => s.id === schedule.request.scenario_id)?.name ??
    schedule.request.scenario?.name ??
    "—";

  const toggle = async (schedule: Schedule, enabled: boolean) => {
    try {
      await automationApi.saveSchedule({ ...schedule, enabled });
      await load();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  const runNow = async (schedule: Schedule) => {
    try {
      await automationApi.runScheduleNow(schedule.id);
      showSuccessToast(t("automation.schedules.started"));
      await load();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  const remove = async (schedule: Schedule) => {
    try {
      await automationApi.deleteSchedule(schedule.id);
      await load();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  return (
    <div className="space-y-4">
      {loadError ? (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-destructive/50 p-4 text-sm"
        >
          <p className="break-words text-destructive">{loadError}</p>
          <Button size="sm" variant="soft" onClick={() => void load()}>
            {t("common.buttons.retry")}
          </Button>
        </div>
      ) : !loaded ? (
        <p className="text-sm text-muted-foreground">
          {t("common.buttons.loading")}
        </p>
      ) : schedules.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          <LuCalendarClock className="size-6" aria-hidden="true" />
          <p>{t("automation.schedules.empty")}</p>
        </div>
      ) : (
        <div className="divide-y rounded-lg border">
          {schedules.map((schedule) => (
            <div
              key={schedule.id}
              className="flex flex-wrap items-center gap-3 p-3 text-sm"
            >
              <AnimatedSwitch
                checked={schedule.enabled}
                onCheckedChange={(on) => void toggle(schedule, on)}
                aria-label={t("automation.schedules.enabled")}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{schedule.name}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {scenarioName(schedule)} ·{" "}
                  {t("automation.schedules.profiles", {
                    count: schedule.request.profile_ids.length,
                  })}{" "}
                  · {describeSchedule(schedule, t)}
                </div>
                {schedule.last_error && (
                  <div className="truncate text-xs text-destructive">
                    {schedule.last_error}
                  </div>
                )}
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <div>
                  {t("automation.schedules.next")}:{" "}
                  {schedule.enabled ? formatTime(schedule.next_run_at) : "—"}
                </div>
                <div>
                  {t("automation.schedules.last")}:{" "}
                  {formatTime(schedule.last_run_at)}
                </div>
              </div>
              {schedule.request.headless && (
                <Badge variant="secondary">
                  {t("automation.schedules.headless")}
                </Badge>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("automation.schedules.runNow")}
                title={t("automation.schedules.runNow")}
                onClick={() => void runNow(schedule)}
              >
                <LuPlay className="size-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.buttons.delete")}
                title={t("common.buttons.delete")}
                onClick={() => void remove(schedule)}
              >
                <LuTrash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t("automation.schedules.hint")}
      </p>
      <NotifyCard />
    </div>
  );
}

export { WEEKDAYS };
