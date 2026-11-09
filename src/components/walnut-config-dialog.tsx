"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast } from "@/lib/toast-utils";
import type { BrowserProfile, WalnutConfig } from "@/types";
import { LoadingButton } from "./loading-button";
import { RippleButton } from "./ui/ripple";
import { defaultWalnutConfig, WalnutConfigForm } from "./walnut-config-form";

interface WalnutConfigDialogProps {
  isOpen: boolean;
  onClose: () => void;
  profile: BrowserProfile | null;
  onSave: (profile: BrowserProfile, config: WalnutConfig) => Promise<void>;
  isRunning?: boolean;
}

export function WalnutConfigDialog({
  isOpen,
  onClose,
  profile,
  onSave,
  isRunning = false,
}: WalnutConfigDialogProps) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<WalnutConfig>(defaultWalnutConfig);
  const [isSaving, setIsSaving] = useState(false);
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (profile?.browser === "walnut" && isOpen) {
      setConfig(profile.walnut_config ?? defaultWalnutConfig());
      setFormKey((k) => k + 1);
    }
  }, [profile, isOpen]);

  if (profile?.browser !== "walnut") return null;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(profile, config);
      onClose();
    } catch (error) {
      showErrorToast(
        t("walnut.saveFailed", { error: translateBackendError(t, error) }),
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[min(85vh,46rem)] max-w-xl flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {t("walnut.dialogTitle", { name: profile.name })}
          </DialogTitle>
        </DialogHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="py-4 pr-3">
            <WalnutConfigForm
              key={formKey}
              config={config}
              version={profile.version}
              readOnly={isRunning}
              onConfigChange={(key, value) =>
                setConfig((previous) => ({ ...previous, [key]: value }))
              }
            />
          </div>
        </ScrollArea>
        <DialogFooter className="shrink-0 border-t pt-4">
          <RippleButton variant="outline" onClick={onClose}>
            {isRunning ? t("common.buttons.close") : t("common.buttons.cancel")}
          </RippleButton>
          {!isRunning && (
            <LoadingButton isLoading={isSaving} onClick={handleSave}>
              {t("common.buttons.save")}
            </LoadingButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
