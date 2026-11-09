"use client";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuCircleDot, LuSquare } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Step } from "@/lib/automation";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import type { BrowserProfile } from "@/types";

interface RecorderStatus {
  active: boolean;
  profile_id: string | null;
  profile_name: string | null;
  step_count: number;
  last_step: string | null;
  steps: Step[];
  ended_reason: string | null;
}

const RECORDER_EVENT = "freenut-recorder-changed";

interface RecorderButtonProps {
  profiles: BrowserProfile[];
  /** Receives the recorded steps when the recording ends. */
  onSteps: (steps: Step[]) => void;
}

/**
 * Records what the user does in a supported browser window and hands the result to
 * the scenario editor as steps.
 */
export function RecorderButton({ profiles, onSteps }: RecorderButtonProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [picking, setPicking] = useState(false);
  const [profileId, setProfileId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const ownsRecording = useRef(false);
  const onStepsRef = useRef(onSteps);
  onStepsRef.current = onSteps;

  const eligible = useMemo(
    () =>
      profiles.filter(
        (p) => p.browser === "camoufox" || p.browser === "walnut",
      ),
    [profiles],
  );

  const collect = async () => {
    if (!ownsRecording.current) return;
    ownsRecording.current = false;
    try {
      const result = await invoke<RecorderStatus>("automation_recorder_stop");
      setStatus(result);
      if (result.steps.length === 0) {
        showErrorToast(t("automation.recorder.empty"));
      } else {
        onStepsRef.current(result.steps);
        showSuccessToast(
          t("automation.recorder.added", { count: result.steps.length }),
        );
      }
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };
  const collectRef = useRef(collect);
  collectRef.current = collect;

  useEffect(() => {
    void invoke<RecorderStatus>("automation_recorder_status")
      .then(setStatus)
      .catch(() => {});
    const unlisten = listen<RecorderStatus>(RECORDER_EVENT, (event) => {
      setStatus(event.payload);
      // The window was closed: keep what was recorded.
      if (!event.payload.active && event.payload.ended_reason !== "stopped") {
        void collectRef.current();
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const start = async () => {
    if (!profileId) return;
    setBusy(true);
    try {
      const next = await invoke<RecorderStatus>("automation_recorder_start", {
        profileId,
      });
      ownsRecording.current = true;
      setStatus(next);
      setPicking(false);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      ownsRecording.current = true;
      await collect();
    } finally {
      setBusy(false);
    }
  };

  if (status?.active) {
    return (
      <Button
        size="sm"
        variant="destructive"
        className="gap-2"
        disabled={busy}
        title={status.last_step ?? undefined}
        onClick={() => void stop()}
      >
        <LuSquare className="size-3.5 fill-current" />
        {t("automation.recorder.stopWithCount", {
          count: status.step_count,
        })}
      </Button>
    );
  }

  return (
    <>
      <Button
        size="sm"
        variant="soft"
        className="gap-2"
        onClick={() => {
          setProfileId((current) => current || eligible[0]?.id || "");
          setPicking(true);
        }}
      >
        <LuCircleDot className="size-4 text-red-500" />
        {t("automation.recorder.record")}
      </Button>
      <Dialog
        open={picking}
        onOpenChange={(open) => !open && setPicking(false)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("automation.recorder.title")}</DialogTitle>
            <DialogDescription>
              {t("automation.recorder.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label>{t("automation.recorder.profile")}</Label>
            {eligible.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("automation.run.noCamoufoxProfiles")}
              </p>
            ) : (
              <Select value={profileId} onValueChange={setProfileId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {eligible.map((profile) => (
                    <SelectItem key={profile.id} value={profile.id}>
                      {profile.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">
              {t("automation.recorder.hint", { placeholder: "{{password}}" })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("automation.recorder.frameHint")}
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPicking(false)}>
              {t("common.buttons.cancel")}
            </Button>
            <Button
              className="gap-2"
              disabled={!profileId || busy}
              onClick={() => void start()}
            >
              <LuCircleDot className="size-4" />
              {t("automation.recorder.start")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
