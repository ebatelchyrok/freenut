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
import type { BrowserProfile, CamoufoxConfig } from "@/types";
import {
  CamoufoxConfigForm,
  defaultCamoufoxConfig,
} from "./camoufox-config-form";
import { LoadingButton } from "./loading-button";
import { RippleButton } from "./ui/ripple";

interface CamoufoxConfigDialogProps {
  isOpen: boolean;
  onClose: () => void;
  profile: BrowserProfile | null;
  onSave: (profile: BrowserProfile, config: CamoufoxConfig) => Promise<void>;
  isRunning?: boolean;
}

export function CamoufoxConfigDialog({
  isOpen,
  onClose,
  profile,
  onSave,
  isRunning = false,
}: CamoufoxConfigDialogProps) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<CamoufoxConfig>(defaultCamoufoxConfig);
  const [isSaving, setIsSaving] = useState(false);
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (profile?.browser === "camoufox" && isOpen) {
      setConfig(profile.camoufox_config ?? defaultCamoufoxConfig());
      setFormKey((k) => k + 1);
    }
  }, [profile, isOpen]);

  if (profile?.browser !== "camoufox") return null;

  const handleSave = async () => {
    if (config.fingerprint) {
      try {
        JSON.parse(config.fingerprint);
      } catch {
        const { toast } = await import("sonner");
        toast.error(t("camoufox.invalidFingerprint"));
        return;
      }
    }
    setIsSaving(true);
    try {
      await onSave(profile, config);
      onClose();
    } catch (error) {
      const { toast } = await import("sonner");
      toast.error(t("camoufox.saveFailed"), {
        description: translateBackendError(t, error),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[min(85vh,52rem)] max-w-2xl flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {t("camoufox.dialogTitle", { name: profile.name })}
          </DialogTitle>
        </DialogHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="py-4 pr-3">
            <CamoufoxConfigForm
              key={formKey}
              config={config}
              version={profile.version}
              profileId={profile.id}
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
