"use client";

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuFolderOpen, LuSearch, LuX } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";

/** A Walnut build FreeNut can launch (see `walnut::locate` in the backend). */
export interface WalnutInstall {
  version: string;
  dir: string;
  executable: string;
  /** default: this FreeNut's folder; known: its other data folder; linked: chosen or found. */
  source: "default" | "known" | "linked";
}

export interface WalnutLinkedFolder {
  dir: string;
  /** Builds in the folder now; zero once it was moved or emptied. */
  builds: number;
}

export interface WalnutLocations {
  defaultDir: string;
  installs: WalnutInstall[];
  linked: WalnutLinkedFolder[];
}

interface WalnutLocatorProps {
  /** After a search, a chosen folder or a forgotten one. */
  onChange?: (locations: WalnutLocations) => void;
}

/**
 * The Walnut builds FreeNut sees, a search through the usual folders and a
 * folder picker: for a build the installer unpacked into another FreeNut data
 * folder, or one built or downloaded by hand.
 */
export function WalnutLocator({ onChange }: WalnutLocatorProps) {
  const { t } = useTranslation();
  const [locations, setLocations] = useState<WalnutLocations | null>(null);
  const [busy, setBusy] = useState<"find" | "pick" | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<WalnutLocations>("get_walnut_locations")
      .then((next) => {
        if (!cancelled) setLocations(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) showErrorToast(translateBackendError(t, err));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const apply = useCallback(
    (next: WalnutLocations) => {
      setLocations(next);
      onChange?.(next);
    },
    [onChange],
  );

  const find = useCallback(async () => {
    setBusy("find");
    try {
      const next = await invoke<WalnutLocations>("find_walnut");
      apply(next);
      if (next.installs.length > 0) {
        showSuccessToast(
          t("walnutLocate.found", { total: next.installs.length }),
        );
      } else {
        showErrorToast(t("walnutLocate.notFound"));
      }
    } catch (err) {
      showErrorToast(translateBackendError(t, err));
    } finally {
      setBusy(null);
    }
  }, [apply, t]);

  const pick = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t("walnutLocate.pickTitle"),
      });
      if (typeof selected !== "string") return;
      setBusy("pick");
      const before = new Set(
        (locations?.installs ?? []).map((install) => install.version),
      );
      const next = await invoke<WalnutLocations>("add_walnut_path", {
        path: selected,
      });
      apply(next);
      const added =
        next.installs.find((install) => !before.has(install.version)) ??
        next.installs.find((install) => install.source === "linked");
      if (added) {
        showSuccessToast(t("walnutLocate.added", { version: added.version }));
      }
    } catch (err) {
      showErrorToast(translateBackendError(t, err));
    } finally {
      setBusy(null);
    }
  }, [apply, locations, t]);

  const forget = useCallback(
    async (dir: string) => {
      try {
        apply(
          await invoke<WalnutLocations>("remove_walnut_path", { path: dir }),
        );
      } catch (err) {
        showErrorToast(translateBackendError(t, err));
      }
    },
    [apply, t],
  );

  const installs = locations?.installs ?? [];
  const linked = locations?.linked ?? [];

  return (
    <section
      aria-labelledby="walnut-locator-title"
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
    >
      <h3 id="walnut-locator-title" className="font-medium text-sm">
        {t("walnutLocate.title")}
      </h3>
      {installs.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {installs.map((install) => (
            <li
              key={`${install.version}:${install.dir}`}
              className="flex min-w-0 items-center gap-2 text-xs"
            >
              <span className="shrink-0 font-medium tabular-nums">
                {install.version}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-muted-foreground"
                title={install.executable}
              >
                {install.dir}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {t(`walnutLocate.source.${install.source}`)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-xs">
          {t("walnutLocate.none")}
        </p>
      )}
      {locations && (
        <p className="min-w-0 text-muted-foreground text-xs">
          {t("walnutLocate.ownFolder")}{" "}
          <span className="break-all font-mono">{locations.defaultDir}</span>
        </p>
      )}
      {linked.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-xs">
            {t("walnutLocate.linkedTitle")}
          </p>
          <ul className="flex flex-col gap-1">
            {linked.map((folder) => (
              <li
                key={folder.dir}
                className="flex min-w-0 items-center gap-2 text-xs"
              >
                <span
                  className="min-w-0 flex-1 truncate font-mono"
                  title={folder.dir}
                >
                  {folder.dir}
                </span>
                {folder.builds === 0 && (
                  <span className="shrink-0 text-warning-text">
                    {t("walnutLocate.emptyFolder")}
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  aria-label={t("walnutLocate.forget")}
                  title={t("walnutLocate.forget")}
                  onClick={() => void forget(folder.dir)}
                >
                  <LuX className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => void find()}
        >
          <LuSearch className="size-4" />
          {busy === "find" ? t("walnutLocate.finding") : t("walnutLocate.find")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => void pick()}
        >
          <LuFolderOpen className="size-4" />
          {t("walnutLocate.pick")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("walnutLocate.findHint")}
      </p>
    </section>
  );
}
