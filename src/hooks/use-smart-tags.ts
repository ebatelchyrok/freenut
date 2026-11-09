"use client";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useState } from "react";
import type { AccountView } from "@/lib/accounts";
import { LEAK_SCORES_EVENT, loadLeakScores } from "@/lib/leak-check";
import { getCurrentOS } from "@/lib/platform";
import {
  indexAccountsByProfile,
  type SmartTag,
  smartTagsIndex,
} from "@/lib/smart-tags";
import type { BrowserProfile } from "@/types";

/** Emitted by the backend whenever the accounts store is written. */
export const ACCOUNTS_CHANGED_EVENT = "accounts-changed";

/** FreeNut smart tags of every profile, kept fresh. */
export function useSmartTags(
  profiles: readonly BrowserProfile[],
): Map<string, SmartTag[]> {
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [scores, setScores] = useState(() => loadLeakScores());
  // "new" and "cold" depend on the clock: refresh them every hour.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const load = () => {
      void invoke<AccountView[]>("accounts_list")
        .then((list) => {
          if (alive) setAccounts(Array.isArray(list) ? list : []);
        })
        .catch(() => undefined);
    };
    load();
    const unlisten = listen(ACCOUNTS_CHANGED_EVENT, load);
    const onScores = () => setScores(loadLeakScores());
    window.addEventListener(LEAK_SCORES_EVENT, onScores);
    window.addEventListener("storage", onScores);
    const timer = window.setInterval(() => setNow(Date.now()), 3_600_000);
    return () => {
      alive = false;
      void unlisten.then((off) => off()).catch(() => undefined);
      window.removeEventListener(LEAK_SCORES_EVENT, onScores);
      window.removeEventListener("storage", onScores);
      window.clearInterval(timer);
    };
  }, []);

  const hostOs = useMemo(() => getCurrentOS(), []);
  return useMemo(
    () =>
      smartTagsIndex(profiles, {
        accountsByProfile: indexAccountsByProfile(accounts),
        leakScores: scores,
        hostOs: hostOs === "unknown" ? null : hostOs,
        now,
      }),
    [profiles, accounts, scores, hostOs, now],
  );
}
