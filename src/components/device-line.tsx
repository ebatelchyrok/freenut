"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  type DeviceProfileLike,
  deviceInfoOf,
  deviceLine,
} from "@/lib/device-line";
import { deviceProblems } from "@/lib/device-plausibility";
import { cn } from "@/lib/utils";

/**
 * "Windows · 1920×1080 · 8 CPU · Intel UHD 620". Muted while the machine is
 * plausible; red, with the reason in the tooltip, when it could not exist.
 */
export function DeviceLine({
  profile,
  className,
}: {
  profile: DeviceProfileLike;
  className?: string;
}) {
  const { t } = useTranslation();
  const info = useMemo(() => deviceInfoOf(profile), [profile]);
  const problems = useMemo(
    () =>
      info
        ? deviceProblems({
            renderer: info.renderer,
            cores: info.cores,
            memory: info.memory,
            screenWidth: info.width,
          })
        : [],
    [info],
  );
  const line = deviceLine(info);
  if (!line) return null;
  const title =
    problems.length > 0
      ? problems
          .map((problem) => {
            switch (problem.kind) {
              case "cores":
                return t("deviceLine.cores", {
                  expected: problem.expected,
                  suggested: problem.suggested,
                });
              case "memory":
                return t("deviceLine.memory", { min: problem.min });
              default:
                return t("deviceLine.screen", { max: problem.max });
            }
          })
          .join("\n")
      : t("deviceLine.ok");
  return (
    <span
      data-testid="device-line"
      title={title}
      className={cn(
        "truncate font-mono text-[11px] tabular-nums",
        problems.length > 0 ? "text-destructive" : "text-muted-foreground",
        className,
      )}
    >
      {line}
    </span>
  );
}
