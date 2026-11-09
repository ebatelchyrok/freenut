"use client";

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuFolderSync } from "react-icons/lu";
import { LoadingButton } from "@/components/loading-button";
import { Button } from "@/components/ui/button";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";

export interface FolderSyncStatus {
  enabled: boolean;
  folder: string | null;
  running: boolean;
  url: string | null;
  error: string | null;
}

/**
 * FreeNut: sync through a folder the user's machines already share, with
 * the sync server running inside the app on each of them.
 */
export function FolderSyncPanel({
  onChanged,
}: {
  onChanged?: (status: FolderSyncStatus) => void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<FolderSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void invoke<FolderSyncStatus>("folder_sync_status")
      .then(setStatus)
      .catch((error: unknown) => {
        console.error("Failed to read folder sync status:", error);
      });
  }, []);

  const choose = useCallback(async () => {
    const picked = await open({
      directory: true,
      multiple: false,
      title: t("sync.folder.pickTitle"),
    });
    if (typeof picked !== "string") return;
    setBusy(true);
    try {
      const next = await invoke<FolderSyncStatus>("folder_sync_enable", {
        folder: picked,
      });
      setStatus(next);
      onChanged?.(next);
      showSuccessToast(t("sync.folder.enabled"));
    } catch (error) {
      showErrorToast(t("sync.folder.enableFailed"), {
        description: translateBackendError(t, error),
      });
    } finally {
      setBusy(false);
    }
  }, [onChanged, t]);

  const disable = useCallback(async () => {
    setBusy(true);
    try {
      const next = await invoke<FolderSyncStatus>("folder_sync_disable");
      setStatus(next);
      onChanged?.(next);
      showSuccessToast(t("sync.folder.disabled"));
    } catch (error) {
      showErrorToast(t("sync.folder.disableFailed"), {
        description: translateBackendError(t, error),
      });
    } finally {
      setBusy(false);
    }
  }, [onChanged, t]);

  return (
    <div className="grid gap-4 py-4">
      <p className="text-sm text-muted-foreground">
        {t("sync.folder.description")}
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>{t("sync.folder.step1")}</li>
        <li>{t("sync.folder.step2")}</li>
        <li>{t("sync.folder.step3")}</li>
        <li>{t("sync.folder.step4")}</li>
      </ol>
      {status?.enabled && (
        <div className="space-y-1 rounded-md border p-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <LuFolderSync className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate" title={status.folder ?? undefined}>
              {status.folder}
            </span>
          </div>
          <p
            className={
              status.running ? "text-muted-foreground" : "text-destructive"
            }
          >
            {status.running
              ? t("sync.folder.active")
              : t("sync.folder.notRunning", { error: status.error ?? "" })}
          </p>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t("sync.folder.encryptionHint")}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {status?.enabled && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void disable()}
          >
            {t("sync.folder.disable")}
          </Button>
        )}
        <LoadingButton isLoading={busy} onClick={() => void choose()}>
          {status?.enabled ? t("sync.folder.change") : t("sync.folder.pick")}
        </LoadingButton>
      </div>
    </div>
  );
}
