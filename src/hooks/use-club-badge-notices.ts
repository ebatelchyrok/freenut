"use client";

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  countDistinctTags,
  evaluateAchievements,
  isNightOwlHour,
  loadUnlockRecord,
  saveUnlockRecord,
} from "@/lib/achievements";
import { showSuccessToast } from "@/lib/toast-utils";
import type { BrowserProfile } from "@/types";

/**
 * Badges the profile list alone can earn, announced as they happen. The very
 * first look only records what is already earned, so an existing farm is not
 * greeted with a pile of toasts.
 */
export function useClubBadgeNotices(
  profiles: readonly BrowserProfile[],
  running: ReadonlySet<string>,
  loading: boolean,
  openClub: () => void,
) {
  const { t } = useTranslation();
  const latest = useRef({ t, openClub });
  latest.current = { t, openClub };

  useEffect(() => {
    if (loading || typeof window === "undefined") return;
    const storage = window.localStorage;
    const stored = loadUnlockRecord(storage);
    const { record, unlocked } = evaluateAchievements(
      {
        profiles: profiles.length,
        tags: countDistinctTags(profiles),
        running: running.size,
        nightOwl: isNightOwlHour(new Date()),
      },
      stored ?? {},
    );
    if (stored !== null && unlocked.length === 0) return;
    saveUnlockRecord(storage, record);
    if (stored === null || unlocked.length === 0) return;
    const { t: translate, openClub: open } = latest.current;
    const first = unlocked[0];
    showSuccessToast(
      unlocked.length === 1
        ? translate("club.unlockedOne", {
            badge: `${first.emoji} ${translate(`club.badges.${first.id}.title`)}`,
          })
        : translate("club.unlockedMany", { count: unlocked.length }),
      {
        action: {
          label: translate("club.open"),
          onClick: () => open(),
        },
      },
    );
  }, [loading, profiles, running]);
}
