"use client";

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuClipboardPaste,
  LuCopy,
  LuMessageSquareHeart,
  LuUsers,
} from "react-icons/lu";
import { useTheme } from "@/components/theme-provider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FadingScrollArea } from "@/components/ui/fading-scroll-area";
import { Input } from "@/components/ui/input";
import { accountsApi } from "@/lib/accounts";
import {
  ACHIEVEMENTS,
  achievementProgress,
  type ClubStats,
  clubRank,
  countDistinctTags,
  evaluateAchievements,
  isNightOwlHour,
  loadUnlockRecord,
  saveUnlockRecord,
  type UnlockRecord,
} from "@/lib/achievements";
import { automationApi } from "@/lib/automation";
import { fireSprinkleConfetti } from "@/lib/confetti";
import {
  applyThemeColors,
  decodeThemeCode,
  encodeThemeCode,
  getThemeByColors,
} from "@/lib/themes";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import { RippleButton } from "./ui/ripple";

/** A build can link its community chat with NEXT_PUBLIC_FREENUT_COMMUNITY_URL. */
const COMMUNITY_URL: string | null =
  process.env.NEXT_PUBLIC_FREENUT_COMMUNITY_URL?.trim() || null;
/** How many lines `club.wisdom.lineN` holds. */
const WISDOM_LINES = 8;

interface AppSettingsLike {
  theme?: string;
  custom_theme?: Record<string, string>;
  [key: string]: unknown;
}

interface ClubDialogProps {
  isOpen: boolean;
  onClose: () => void;
  runningCount: number;
  onOpenFeedback: () => void;
}

async function collectStats(runningCount: number): Promise<{
  stats: Partial<ClubStats>;
  settings: AppSettingsLike | null;
}> {
  const [profiles, groups, proxies, accounts, scenarios, runs, settings] =
    await Promise.allSettled([
      invoke<{ tags?: string[] | null }[]>("list_browser_profiles"),
      invoke<unknown[]>("get_profile_groups"),
      invoke<unknown[]>("get_stored_proxies"),
      accountsApi.list(),
      automationApi.listScenarios(),
      automationApi.listRuns(),
      invoke<AppSettingsLike>("get_app_settings"),
    ]);
  const stats: Partial<ClubStats> = {
    running: runningCount,
    nightOwl: isNightOwlHour(new Date()),
  };
  if (profiles.status === "fulfilled") {
    stats.profiles = profiles.value.length;
    stats.tags = countDistinctTags(profiles.value);
  }
  if (groups.status === "fulfilled") stats.folders = groups.value.length;
  if (proxies.status === "fulfilled") stats.proxies = proxies.value.length;
  if (accounts.status === "fulfilled") stats.accounts = accounts.value.length;
  if (scenarios.status === "fulfilled") {
    stats.scenarios = scenarios.value.length;
  }
  if (runs.status === "fulfilled") {
    stats.successfulRuns = runs.value.reduce(
      (sum, run) =>
        sum + run.profiles.filter((p) => p.status === "success").length,
      0,
    );
  }
  const appSettings = settings.status === "fulfilled" ? settings.value : null;
  if (appSettings) {
    stats.funTheme =
      appSettings.theme === "custom" &&
      Boolean(
        appSettings.custom_theme &&
          getThemeByColors(appSettings.custom_theme)?.fun,
      );
  }
  return { stats, settings: appSettings };
}

/**
 * The FreeNut Club: badges for what the person already does, a rank, theme
 * share codes for the community chat and a line of squirrel wisdom.
 */
export function ClubDialog({
  isOpen,
  onClose,
  runningCount,
  onOpenFeedback,
}: ClubDialogProps) {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const { setTheme } = useTheme();
  const [stats, setStats] = useState<Partial<ClubStats>>({});
  const [record, setRecord] = useState<UnlockRecord>({});
  const [settings, setSettings] = useState<AppSettingsLike | null>(null);
  const [code, setCode] = useState("");
  const [wisdom, setWisdom] = useState(1);

  const refresh = useCallback(async () => {
    const collected = await collectStats(runningCount);
    setStats(collected.stats);
    setSettings(collected.settings);
    const storage =
      typeof window === "undefined" ? undefined : window.localStorage;
    const stored = loadUnlockRecord(storage) ?? {};
    const { record: next, unlocked } = evaluateAchievements(
      collected.stats,
      stored,
    );
    setRecord(next);
    if (unlocked.length > 0) {
      saveUnlockRecord(storage, next);
      if (!reducedMotion) fireSprinkleConfetti();
      showSuccessToast(
        unlocked.length === 1
          ? t("club.unlockedOne", {
              badge: `${unlocked[0].emoji} ${t(`club.badges.${unlocked[0].id}.title`)}`,
            })
          : t("club.unlockedMany", { count: unlocked.length }),
      );
    }
  }, [reducedMotion, runningCount, t]);

  useEffect(() => {
    if (!isOpen) return;
    setWisdom(1 + Math.floor(Math.random() * WISDOM_LINES));
    void refresh();
  }, [isOpen, refresh]);

  const rank = useMemo(() => clubRank(record), [record]);

  const customColors =
    settings?.theme === "custom" &&
    settings.custom_theme &&
    Object.keys(settings.custom_theme).length > 0
      ? settings.custom_theme
      : null;

  const copyThemeCode = useCallback(async () => {
    if (!customColors) return;
    const preset = getThemeByColors(customColors);
    try {
      await navigator.clipboard.writeText(
        encodeThemeCode(customColors, preset?.name),
      );
      showSuccessToast(t("club.share.copied"), { sound: "copy" });
    } catch (err) {
      console.error("Failed to copy the theme code:", err);
    }
  }, [customColors, t]);

  const applyThemeCode = useCallback(async () => {
    const decoded = decodeThemeCode(code);
    if (!decoded) {
      showErrorToast(t("club.share.invalid"));
      return;
    }
    try {
      const current =
        settings ?? (await invoke<AppSettingsLike>("get_app_settings"));
      const saved = await invoke<AppSettingsLike>("save_app_settings", {
        settings: {
          ...current,
          theme: "custom",
          custom_theme: decoded.colors,
        },
      });
      setSettings(saved);
      applyThemeColors(decoded.colors);
      setTheme("custom");
      setCode("");
      showSuccessToast(
        t("club.share.applied", {
          name: decoded.name ?? t("club.share.unnamed"),
        }),
      );
      void refresh();
    } catch (err) {
      console.error("Failed to apply the theme code:", err);
      showErrorToast(t("club.share.applyFailed"));
    }
  }, [code, refresh, setTheme, settings, t]);

  const pasteCode = useCallback(async () => {
    try {
      setCode((await navigator.clipboard.readText()).trim());
    } catch (err) {
      console.warn("Clipboard read failed:", err);
    }
  }, []);

  const statCards: { id: keyof ClubStats; value: number | undefined }[] = [
    { id: "profiles", value: stats.profiles },
    { id: "accounts", value: stats.accounts },
    { id: "scenarios", value: stats.scenarios },
    { id: "successfulRuns", value: stats.successfulRuns },
  ];

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl" data-dialog="club">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span aria-hidden="true">🐿️</span>
            {t("club.title")}
          </DialogTitle>
          <DialogDescription>{t("club.description")}</DialogDescription>
        </DialogHeader>

        <FadingScrollArea className="-mx-1 grid max-h-[65vh] gap-4 overflow-y-auto px-1">
          <section
            data-slot="club-rank"
            className="grid gap-3 rounded-xl bg-primary/8 p-3"
          >
            <div className="flex items-center gap-3">
              <span className="text-3xl" aria-hidden="true">
                {rank.rank.emoji}
              </span>
              <div className="grid min-w-0 flex-1 gap-0.5">
                <p className="text-sm font-semibold">
                  {t(`club.ranks.${rank.rank.id}`)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {rank.next
                    ? t("club.rankProgress", {
                        count: rank.count,
                        total: rank.total,
                        left: rank.next.from - rank.count,
                        next: t(`club.ranks.${rank.next.id}`),
                      })
                    : t("club.rankTop", { count: rank.count })}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {statCards.map(({ id, value }) => (
                <div
                  key={id}
                  className="grid min-w-0 justify-items-center rounded-lg bg-background/60 px-2 py-1.5 text-center"
                >
                  <span className="text-sm font-semibold tabular-nums">
                    {value ?? "—"}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {t(`club.stats.${id}`)}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="club-badges" className="grid gap-2">
            <h3
              id="club-badges"
              className="text-xs font-medium text-muted-foreground"
            >
              {t("club.badgesTitle")}
            </h3>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2">
              {ACHIEVEMENTS.map((achievement) => {
                const earned = Boolean(record[achievement.id]);
                const progress = achievementProgress(achievement, stats);
                return (
                  <li
                    key={achievement.id}
                    data-slot="club-badge"
                    data-earned={earned}
                    className={cn(
                      "grid gap-1 rounded-lg p-2.5 transition-colors",
                      earned
                        ? "bg-success/10 ring-1 ring-success/30"
                        : "bg-foreground/4",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "text-xl",
                          !earned && "opacity-40 grayscale",
                        )}
                      >
                        {achievement.emoji}
                      </span>
                      <span className="min-w-0 text-sm leading-tight font-medium">
                        {t(`club.badges.${achievement.id}.title`)}
                      </span>
                    </div>
                    <p className="text-[11px] leading-snug text-muted-foreground">
                      {t(`club.badges.${achievement.id}.body`)}
                    </p>
                    {earned ? (
                      <p className="text-[10px] font-medium text-success-text">
                        {t("club.earned", {
                          date: new Date(
                            record[achievement.id],
                          ).toLocaleDateString(),
                        })}
                      </p>
                    ) : achievement.goal > 1 ? (
                      <div
                        className="h-1 overflow-hidden rounded-full bg-foreground/8"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={progress.goal}
                        aria-valuenow={progress.current}
                        aria-label={t(`club.badges.${achievement.id}.title`)}
                      >
                        <div
                          className="h-full rounded-full bg-primary/70"
                          style={{
                            width: `${(progress.current / progress.goal) * 100}%`,
                          }}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section
            aria-labelledby="club-share"
            className="grid gap-2 rounded-lg bg-foreground/4 p-3"
          >
            <h3 id="club-share" className="text-sm font-medium">
              {t("club.share.title")}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t("club.share.description")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <RippleButton
                variant="outline"
                size="sm"
                data-slot="club-copy-theme"
                disabled={!customColors}
                title={customColors ? undefined : t("club.share.pickFirst")}
                onClick={() => void copyThemeCode()}
              >
                <LuCopy className="size-3.5" aria-hidden="true" />
                {t("club.share.copy")}
              </RippleButton>
              {!customColors && (
                <span className="text-[11px] text-muted-foreground">
                  {t("club.share.pickFirst")}
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <Input
                data-slot="club-theme-code"
                value={code}
                placeholder={t("club.share.placeholder")}
                aria-label={t("club.share.placeholder")}
                onChange={(event) => setCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && code.trim()) {
                    event.preventDefault();
                    void applyThemeCode();
                  }
                }}
              />
              <RippleButton
                variant="ghost"
                size="sm"
                aria-label={t("club.share.paste")}
                title={t("club.share.paste")}
                onClick={() => void pasteCode()}
              >
                <LuClipboardPaste className="size-3.5" aria-hidden="true" />
              </RippleButton>
              <RippleButton
                size="sm"
                data-slot="club-apply-theme"
                disabled={!code.trim()}
                onClick={() => void applyThemeCode()}
              >
                {t("club.share.apply")}
              </RippleButton>
            </div>
          </section>

          <section className="grid gap-2 rounded-lg bg-foreground/4 p-3">
            <p className="text-xs text-muted-foreground italic">
              <span aria-hidden="true">🌰 </span>
              {t(`club.wisdom.line${wisdom}`)}
            </p>
            <div className="flex flex-wrap gap-2">
              {COMMUNITY_URL && (
                <RippleButton
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (COMMUNITY_URL) void openUrl(COMMUNITY_URL);
                  }}
                >
                  <LuUsers className="size-3.5" aria-hidden="true" />
                  {t("club.community")}
                </RippleButton>
              )}
              <RippleButton
                variant="outline"
                size="sm"
                onClick={onOpenFeedback}
              >
                <LuMessageSquareHeart className="size-3.5" aria-hidden="true" />
                {t("rail.more.feedback")}
              </RippleButton>
            </div>
          </section>
        </FadingScrollArea>
      </DialogContent>
    </Dialog>
  );
}
