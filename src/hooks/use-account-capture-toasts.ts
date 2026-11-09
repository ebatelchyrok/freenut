"use client";

import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { AccountCapturedEvent } from "@/lib/accounts";
import { showSuccessToast } from "@/lib/toast-utils";

/**
 * A toast whenever the browser extension saves a login typed into a
 * profile's browser, with a button to the account.
 */
export function useAccountCaptureToasts(
  profileName: (id: string) => string | undefined,
  onOpen: () => void,
) {
  const { t } = useTranslation();
  const nameRef = useRef(profileName);
  nameRef.current = profileName;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;

  useEffect(() => {
    const unlisten = listen<AccountCapturedEvent>(
      "account-captured",
      (event) => {
        const { status, site, login, profile_id, id } = event.payload;
        const profile = nameRef.current(profile_id) ?? "";
        showSuccessToast(
          t(
            status === "created"
              ? "accounts.capture.savedToast"
              : "accounts.capture.updatedToast",
            { site, login: login || "—" },
          ),
          {
            // One toast per account: a retyped password replaces it.
            id: `account-captured-${id}`,
            description: profile
              ? t("accounts.capture.toastProfile", { profile })
              : undefined,
            action: {
              label: t("accounts.capture.open"),
              onClick: () => openRef.current(),
            },
          },
        );
      },
    );
    return () => {
      void unlisten.then((off) => off()).catch(() => undefined);
    };
  }, [t]);
}
