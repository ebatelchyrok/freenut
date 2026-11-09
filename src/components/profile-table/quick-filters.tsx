"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuFolder, LuSparkles, LuTag, LuX } from "react-icons/lu";
import {
  ALL_GROUPS_ID,
  buildFolderTree,
  type FolderGroup,
  type FolderNode,
  flattenFolders,
  selectionIdForNode,
} from "@/lib/group-folders";
import {
  type ChipState,
  chipState,
  removeKey,
  toggleChip,
  usesKey,
} from "@/lib/search-tokens";
import type { SmartTag, SmartTone } from "@/lib/smart-tags";
import { cn } from "@/lib/utils";

const TAG_KEYS = ["tag", "tags"];
const SMART_KEYS = ["smart", "auto"];
const TAG_LIMIT = 14;
const GHOST =
  "h-6 rounded-md px-2 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

interface QuickFilterProfile {
  id: string;
  tags?: string[];
}

interface QuickFiltersProps {
  profiles: readonly QuickFilterProfile[];
  smartTags: ReadonlyMap<string, readonly SmartTag[]>;
  query: string;
  onQueryChange: (query: string) => void;
  groups: readonly FolderGroup[];
  selectedGroupId: string;
  onGroupSelect: (groupId: string) => void;
}

interface ChipProps {
  label: string;
  count: number;
  state: ChipState;
  tone?: SmartTone;
  title?: string;
  onToggle: (mode: "include" | "exclude") => void;
}

function Chip({ label, count, state, tone, title, onToggle }: ChipProps) {
  // Colour only where there is a problem: bad and warn smart tags get a dot.
  const dot =
    tone === "bad" ? "bg-destructive" : tone === "warn" ? "bg-amber-500" : null;
  return (
    <button
      type="button"
      title={title}
      aria-pressed={state !== "off"}
      onClick={(event) =>
        onToggle(event.altKey || event.shiftKey ? "exclude" : "include")
      }
      onContextMenu={(event) => {
        event.preventDefault();
        onToggle("exclude");
      }}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs tabular-nums transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        state === "off" &&
          "border-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        state === "include" &&
          "border-foreground/20 bg-foreground/10 text-foreground",
        state === "exclude" &&
          "border-foreground/15 text-muted-foreground line-through",
      )}
    >
      {dot && <span className={cn("size-1.5 rounded-full", dot)} />}
      <span className="max-w-[14rem] truncate">{label}</span>
      <span className="text-muted-foreground/70">{count}</span>
    </button>
  );
}

function ClearButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <LuX className="size-3.5" />
    </button>
  );
}

function findNode(
  tree: readonly FolderNode[],
  selectedGroupId: string,
): FolderNode | null {
  if (selectedGroupId === ALL_GROUPS_ID) return null;
  return (
    flattenFolders(tree).find(
      (node) =>
        selectionIdForNode(node) === selectedGroupId ||
        node.group?.id === selectedGroupId,
    ) ?? null
  );
}

/**
 * One row of one-click filters above the profile table: subfolders of the
 * current group, user tags and smart tags. Click filters, Alt/Shift+click or
 * right-click excludes, a second click removes. Everything lands in the search
 * query, so a filter can still be read, edited and saved as a view.
 */
export function ProfileQuickFilters({
  profiles,
  smartTags,
  query,
  onQueryChange,
  groups,
  selectedGroupId,
  onGroupSelect,
}: QuickFiltersProps) {
  const { t } = useTranslation();
  const [showAllTags, setShowAllTags] = useState(false);

  const tree = useMemo(() => buildFolderTree(groups), [groups]);
  const current = useMemo(
    () => findNode(tree, selectedGroupId),
    [tree, selectedGroupId],
  );
  const subfolders = current ? current.children : tree;

  const { tagCounts, untagged } = useMemo(() => {
    const counts = new Map<string, number>();
    let none = 0;
    for (const profile of profiles) {
      const tags = profile.tags ?? [];
      if (tags.length === 0) none++;
      for (const tag of new Set(tags)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    const sorted = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    return { tagCounts: sorted, untagged: none };
  }, [profiles]);

  const smartCounts = useMemo(() => {
    const counts = new Map<string, { count: number; tone: SmartTone }>();
    for (const profile of profiles) {
      for (const tag of smartTags.get(profile.id) ?? []) {
        const entry = counts.get(tag.id);
        if (entry) entry.count++;
        else counts.set(tag.id, { count: 1, tone: tag.tone });
      }
    }
    return [...counts.entries()];
  }, [profiles, smartTags]);

  const hasFolders = subfolders.length > 0;
  if (!hasFolders && tagCounts.length === 0 && smartCounts.length === 0) {
    return null;
  }

  const shownTags = showAllTags ? tagCounts : tagCounts.slice(0, TAG_LIMIT);
  const hiddenTags = tagCounts.length - shownTags.length;
  const toggle = (
    key: string,
    aliases: string[],
    value: string,
    mode: "include" | "exclude",
  ) => onQueryChange(toggleChip(query, key, value, mode, aliases));
  const hint = t("quickFilters.hint");

  return (
    <div
      className="mb-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1"
      data-testid="profile-quick-filters"
    >
      {hasFolders && (
        <div className="flex flex-wrap items-center gap-1">
          <LuFolder
            className="size-3.5 text-muted-foreground"
            aria-label={t("quickFilters.folders")}
          />
          {subfolders.map((node) => (
            <button
              key={node.path}
              type="button"
              onClick={() => onGroupSelect(selectionIdForNode(node))}
              className={cn(
                GHOST,
                "inline-flex items-center gap-1.5 tabular-nums",
              )}
              title={node.path}
            >
              <span className="max-w-[12rem] truncate">{node.name}</span>
              <span className="text-muted-foreground/70">
                {node.totalCount}
              </span>
            </button>
          ))}
        </div>
      )}

      {(tagCounts.length > 0 || untagged > 0) && (
        <div className="flex flex-wrap items-center gap-1">
          <LuTag
            className="size-3.5 text-muted-foreground"
            aria-label={t("quickFilters.tags")}
          />
          {shownTags.map(([tag, count]) => (
            <Chip
              key={tag}
              label={tag}
              count={count}
              title={hint}
              state={chipState(query, "tag", tag, ["tags"])}
              onToggle={(mode) => toggle("tag", ["tags"], tag, mode)}
            />
          ))}
          {hiddenTags > 0 && (
            <button
              type="button"
              onClick={() => setShowAllTags(true)}
              className={GHOST}
            >
              {t("quickFilters.more", { count: hiddenTags })}
            </button>
          )}
          {showAllTags && tagCounts.length > TAG_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllTags(false)}
              className={GHOST}
            >
              {t("quickFilters.less")}
            </button>
          )}
          {untagged > 0 && tagCounts.length > 0 && (
            <Chip
              label={t("quickFilters.untagged")}
              count={untagged}
              title={hint}
              state={chipState(query, "tag", "none", ["tags"])}
              onToggle={(mode) => toggle("tag", ["tags"], "none", mode)}
            />
          )}
          {usesKey(query, TAG_KEYS) && (
            <ClearButton
              label={t("quickFilters.clear")}
              onClick={() => onQueryChange(removeKey(query, TAG_KEYS))}
            />
          )}
        </div>
      )}

      {smartCounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <LuSparkles
            className="size-3.5 text-muted-foreground"
            aria-label={t("quickFilters.smart")}
          />
          {smartCounts.map(([id, { count, tone }]) => (
            <Chip
              key={id}
              label={t(`quickFilters.smartLabels.${id}`, { defaultValue: id })}
              count={count}
              tone={tone}
              title={hint}
              state={chipState(query, "smart", id, ["auto"])}
              onToggle={(mode) => toggle("smart", ["auto"], id, mode)}
            />
          ))}
          {usesKey(query, SMART_KEYS) && (
            <ClearButton
              label={t("quickFilters.clear")}
              onClick={() => onQueryChange(removeKey(query, SMART_KEYS))}
            />
          )}
        </div>
      )}
    </div>
  );
}
