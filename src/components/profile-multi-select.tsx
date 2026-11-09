"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuSearch } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

interface ProfileMultiSelectProps {
  profiles: BrowserProfile[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  idPrefix: string;
  className?: string;
  /** Height of the list. */
  listClassName?: string;
  emptyText?: string;
}

/**
 * A searchable checklist of profiles with "select all" over what is
 * visible, and quick filters by tag.
 */
export function ProfileMultiSelect({
  profiles,
  selected,
  onChange,
  idPrefix,
  className,
  listClassName,
  emptyText,
}: ProfileMultiSelectProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);

  const tags = useMemo(() => {
    const all = new Set<string>();
    for (const p of profiles) for (const x of p.tags ?? []) all.add(x);
    return [...all].sort((a, b) => a.localeCompare(b)).slice(0, 12);
  }, [profiles]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return profiles.filter(
      (p) =>
        (!q ||
          p.name.toLowerCase().includes(q) ||
          (p.tags ?? []).some((x) => x.toLowerCase().includes(q)) ||
          (p.note ?? "").toLowerCase().includes(q)) &&
        (!tag || (p.tags ?? []).includes(tag)),
    );
  }, [profiles, query, tag]);

  const allVisibleSelected =
    visible.length > 0 && visible.every((p) => selected.has(p.id));

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    onChange(next);
  };

  return (
    <div className={cn("grid gap-2", className)}>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <LuSearch className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("automation.run.searchProfiles")}
            className="h-8 pl-8 text-sm"
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          disabled={visible.length === 0}
          onClick={() => {
            const next = new Set(selected);
            for (const p of visible) {
              if (allVisibleSelected) next.delete(p.id);
              else next.add(p.id);
            }
            onChange(next);
          }}
        >
          {allVisibleSelected
            ? t("automation.run.deselectAll")
            : t("automation.run.selectAll")}
        </Button>
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {tags.map((x) => (
            <button
              key={x}
              type="button"
              onClick={() => setTag((cur) => (cur === x ? null : x))}
              className={cn(
                "cursor-pointer rounded-full border px-2 py-0.5 text-xs",
                tag === x
                  ? "border-primary bg-primary/10 text-foreground"
                  : "text-muted-foreground hover:bg-accent",
              )}
            >
              #{x}
            </button>
          ))}
        </div>
      )}
      <div
        className={cn(
          "max-h-56 overflow-y-auto rounded-md border",
          listClassName,
        )}
      >
        {profiles.length === 0 ? (
          <p className="p-3 text-xs text-muted-foreground">
            {emptyText ?? t("automation.run.noCamoufoxProfiles")}
          </p>
        ) : (
          visible.map((profile) => (
            <div
              key={profile.id}
              className="flex items-center gap-2 border-b px-3 py-1.5 text-sm last:border-b-0 hover:bg-accent/50"
            >
              <Checkbox
                id={`${idPrefix}-${profile.id}`}
                checked={selected.has(profile.id)}
                onCheckedChange={(v) => toggle(profile.id, v === true)}
              />
              <label
                htmlFor={`${idPrefix}-${profile.id}`}
                className="min-w-0 flex-1 cursor-pointer truncate"
              >
                {profile.name}
              </label>
              {profile.process_id ? (
                <span className="text-xs text-success-text">
                  {t("automation.run.running")}
                </span>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
