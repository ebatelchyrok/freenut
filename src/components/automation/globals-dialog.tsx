"use client";

import {
  type ClipboardEvent,
  type FormEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { LuPlus, LuTrash2 } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { automationApi, type GlobalVar } from "@/lib/automation";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const GRID =
  "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_3rem_2rem] items-center gap-2";

interface Row extends GlobalVar {
  key: string;
}

let rowSeq = 0;
const toRow = (global: GlobalVar): Row => ({ ...global, key: `g${++rowSeq}` });
const blankRow = (): Row => toRow({ name: "", value: "", secret: false });

/** `name=value` or `name<Tab>value` lines, e.g. pasted from a spreadsheet. */
function parseLines(text: string): GlobalVar[] {
  const out: GlobalVar[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([^=\t]+?)\s*(?:=|\t)(.*)$/);
    if (match) {
      out.push({ name: match[1], value: match[2].trim(), secret: false });
    }
  }
  return out;
}

export function GlobalsDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (globals: GlobalVar[]) => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setRevealed(new Set());
    automationApi
      .getGlobals()
      .then((list) => {
        if (alive) setRows(list.length > 0 ? list.map(toRow) : [blankRow()]);
      })
      .catch((error) => {
        if (alive) showErrorToast(translateBackendError(t, error));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, t]);

  const problems = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const name = row.name.trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const found = new Map<string, string>();
    for (const row of rows) {
      const name = row.name.trim();
      if (!name) continue;
      if (!NAME_RE.test(name)) {
        found.set(row.key, t("automation.globals.invalidName"));
      } else if ((counts.get(name) ?? 0) > 1) {
        found.set(row.key, t("automation.globals.duplicate"));
      }
    }
    return found;
  }, [rows, t]);

  const update = (key: string, patch: Partial<GlobalVar>) =>
    setRows((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  const remove = (key: string) =>
    setRows((prev) => prev.filter((row) => row.key !== key));
  const toggleReveal = (key: string) =>
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const pasteLines = (key: string, event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!/[\n\t=]/.test(text)) return;
    const parsed = parseLines(text);
    if (parsed.length === 0) return;
    event.preventDefault();
    setRows((prev) => {
      const index = prev.findIndex((row) => row.key === key);
      if (index < 0) return [...prev, ...parsed.map(toRow)];
      const current = prev[index];
      const keep = current.name.trim() !== "" || current.value !== "";
      return [
        ...prev.slice(0, keep ? index + 1 : index),
        ...parsed.map(toRow),
        ...prev.slice(index + 1),
      ];
    });
  };

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving || loading || problems.size > 0) return;
    setSaving(true);
    try {
      const saved = await automationApi.saveGlobals(
        rows
          .map(({ name, value, secret }) => ({
            name: name.trim(),
            value,
            secret,
          }))
          .filter((row) => row.name !== ""),
      );
      onSaved?.(saved);
      showSuccessToast(t("automation.globals.saved"));
      onOpenChange(false);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={(event) => void save(event)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("automation.globals.title")}</DialogTitle>
            <DialogDescription>
              {t("automation.globals.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid max-h-[50vh] gap-2 overflow-y-auto pr-1">
            {rows.length > 0 && (
              <div className={cn(GRID, "text-xs text-muted-foreground")}>
                <span>{t("automation.globals.name")}</span>
                <span>{t("automation.globals.value")}</span>
                <span className="text-center">
                  {t("automation.globals.secret")}
                </span>
                <span aria-hidden="true" />
              </div>
            )}
            {rows.map((row) => {
              const problem = problems.get(row.key);
              const hidden = row.secret && !revealed.has(row.key);
              return (
                <div key={row.key} className="grid gap-1">
                  <div className={GRID}>
                    <Input
                      value={row.name}
                      aria-label={t("automation.globals.name")}
                      aria-invalid={problem ? true : undefined}
                      className={cn(
                        "h-8 font-mono text-xs",
                        problem && "border-destructive",
                      )}
                      placeholder="site_url"
                      autoComplete="off"
                      spellCheck={false}
                      onPaste={(event) => pasteLines(row.key, event)}
                      onChange={(event) =>
                        update(row.key, { name: event.target.value })
                      }
                    />
                    <div className="relative">
                      <Input
                        type={hidden ? "password" : "text"}
                        value={row.value}
                        aria-label={t("automation.globals.value")}
                        className={cn(
                          "h-8 font-mono text-xs",
                          row.secret && "pr-16",
                        )}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) =>
                          update(row.key, { value: event.target.value })
                        }
                      />
                      {row.secret && (
                        <button
                          type="button"
                          className="absolute inset-y-0 right-2 rounded text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                          onClick={() => toggleReveal(row.key)}
                        >
                          {hidden
                            ? t("automation.globals.show")
                            : t("automation.globals.hide")}
                        </button>
                      )}
                    </div>
                    <div className="flex justify-center">
                      <Checkbox
                        checked={row.secret}
                        aria-label={t("automation.globals.secret")}
                        onCheckedChange={(v) =>
                          update(row.key, { secret: v === true })
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      aria-label={t("automation.globals.remove")}
                      title={t("automation.globals.remove")}
                      onClick={() => remove(row.key)}
                    >
                      <LuTrash2 className="size-4" />
                    </Button>
                  </div>
                  {problem && (
                    <p className="text-xs text-destructive-text">{problem}</p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-2"
              onClick={() => setRows((prev) => [...prev, blankRow()])}
            >
              <LuPlus className="size-4" />
              {t("automation.globals.add")}
            </Button>
            <span className="text-xs text-muted-foreground">
              {t("automation.globals.pasteHint")}
            </span>
          </div>
          <DialogFooter>
            <Button
              type="submit"
              size="sm"
              disabled={saving || loading || problems.size > 0}
            >
              {t("automation.globals.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
