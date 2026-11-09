"use client";

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuLink } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";

interface BulkOpenUrlDialogProps {
  profileIds: string[] | null;
  onClose: () => void;
}

interface BulkOutcome {
  done: number;
  failed: string[];
}

/** FreeNut: open one address in every selected profile at once. */
export function BulkOpenUrlDialog({
  profileIds,
  onClose,
}: BulkOpenUrlDialogProps) {
  const { t } = useTranslation();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const count = profileIds?.length ?? 0;

  useEffect(() => {
    if (profileIds === null) setBusy(false);
  }, [profileIds]);

  const submit = async () => {
    if (!profileIds || !url.trim()) return;
    setBusy(true);
    try {
      const outcome = await invoke<BulkOutcome>(
        "freenut_open_url_in_profiles",
        { profileIds, url },
      );
      if (outcome.failed.length > 0) {
        showErrorToast(
          t("freenut.bulk.openUrlPartial", {
            done: outcome.done,
            total: profileIds.length,
          }),
          { description: outcome.failed.slice(0, 3).join("\n") },
        );
      } else {
        showSuccessToast(
          t("freenut.bulk.openUrlDone", { count: outcome.done }),
        );
      }
      onClose();
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={profileIds !== null}
      onOpenChange={(open) => !open && !busy && onClose()}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("freenut.bulk.openUrlTitle", { count })}</DialogTitle>
          <DialogDescription>
            {t("freenut.bulk.openUrlDescription")}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={url}
          placeholder="https://example.com"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common.buttons.cancel")}
          </Button>
          <Button
            className="gap-2"
            disabled={busy || !url.trim()}
            onClick={() => void submit()}
          >
            <LuLink className="size-4" />
            {t("freenut.bulk.openUrlSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
