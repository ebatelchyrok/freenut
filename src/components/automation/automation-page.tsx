"use client";

import { listen } from "@tauri-apps/api/event";
import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCopy,
  LuDownload,
  LuFileUp,
  LuHistory,
  LuKeyboard,
  LuPlay,
  LuPlus,
  LuRedo2,
  LuSave,
  LuSearch,
  LuSparkles,
  LuTrash2,
  LuUndo2,
  LuWorkflow,
  LuX,
} from "react-icons/lu";
import {
  AiScenarioDialog,
  type ApplyMode,
} from "@/components/automation/ai-dialog";
import { AutomationApiPanel } from "@/components/automation/api-panel";
import { GlobalsDialog } from "@/components/automation/globals-dialog";
import { RecorderButton } from "@/components/automation/recorder-button";
import { RunScenarioDialog } from "@/components/automation/run-dialog";
import { RunsPanel } from "@/components/automation/runs-panel";
import { SchedulesPanel } from "@/components/automation/schedules-panel";
import {
  StepList,
  type StepTools,
  StepToolsProvider,
} from "@/components/automation/step-editor";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import {
  AnimatedTabs,
  AnimatedTabsList,
  AnimatedTabsTrigger,
} from "@/components/ui/animated-tabs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  actionSpec,
  automationApi,
  cloneStep,
  countSteps,
  createStep,
  emptyScenario,
  newStepId,
  pickedSelector,
  RUN_UPDATED_EVENT,
  type RunState,
  type Scenario,
  type Step,
} from "@/lib/automation";
import {
  collectVariables,
  diffSteps,
  duplicateSteps,
  matchSteps,
  removeSteps,
  setAllEnabled,
  setEnabledFor,
  topLevelIndex,
  validateSteps,
  wrapMany,
} from "@/lib/automation-edit";
import {
  type EditHistory,
  emptyHistory,
  recordEdit,
  redoEdit,
  undoEdit,
} from "@/lib/automation-history";
import { TEMPLATE_GROUPS, templateScenario } from "@/lib/automation-templates";
import { type ScenarioVersion, trackVersion } from "@/lib/automation-versions";
import { translateBackendError } from "@/lib/backend-errors";
import {
  dismissToast,
  showErrorToast,
  showSuccessToast,
  showToast,
} from "@/lib/toast-utils";
import { cn } from "@/lib/utils";
import type { BrowserProfile } from "@/types";

type AutomationTab = "scenarios" | "runs" | "schedules" | "api";

const TEST_PROFILE_KEY = "freenut.automation.testProfile";

const TEMPLATE_BUILTINS = [
  "{{profile.name}}",
  "{{profile.id}}",
  "{{random_int:1:10}}",
  "{{random_string:8}}",
  "{{random_item:a|b|c}}",
  "{{random_line:var}}",
  "{{account.login}}",
  "{{account.password}}",
  "{{totp}}",
  "{{account.login|login}}",
  "{{fake.full_name}}",
  "{{fake.email}}",
  "{{fake.username}}",
  "{{fake.password}}",
  "{{fake.birth_date}}",
  "{{mail.address}}",
  "{{mail.code}}",
  "{{mail.link}}",
  "{{pick_line:var}}",
  "{{timestamp}}",
  "{{date}}",
  "{{uuid}}",
].join(", ");

interface AutomationPageProps {
  isOpen: boolean;
  onClose: () => void;
  subPage?: boolean;
  profiles: BrowserProfile[];
}

function sameScenario(a: Scenario | null, b: Scenario | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Dolphin{anty}-style scenario automation: a visual block builder, mass runs
 * across profiles with live progress, and the API to drive it from code.
 * Runs locally on Camoufox and Walnut — free, no account.
 */
export function AutomationPage({
  isOpen,
  onClose,
  subPage,
  profiles,
}: AutomationPageProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<AutomationTab>("scenarios");
  const [schedulesKey, setSchedulesKey] = useState(0);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Scenario | null>(null);
  const [saved, setSaved] = useState<Scenario | null>(null);
  const [query, setQuery] = useState("");
  const [runs, setRuns] = useState<RunState[]>([]);
  const [runContext, setRunContext] = useState<{
    scenario: Scenario;
    startStep?: number;
    retryProfiles?: string[];
    retryHeadless?: boolean;
    retryConcurrency?: number;
  } | null>(null);
  const [deleting, setDeleting] = useState<Scenario | null>(null);
  const [saving, setSaving] = useState(false);
  const [stepQuery, setStepQuery] = useState("");
  const [matchCursor, setMatchCursor] = useState(-1);
  const [selectedSteps, setSelectedSteps] = useState<Set<string>>(
    () => new Set(),
  );
  const [versions, setVersions] = useState<ScenarioVersion[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const [history, setHistory] = useState<EditHistory<Step[]>>(emptyHistory);
  const [aiOpen, setAiOpen] = useState<"edit" | "new" | null>(null);
  const [globalsOpen, setGlobalsOpen] = useState(false);
  const [globalNames, setGlobalNames] = useState<string[]>([]);
  useEffect(() => {
    automationApi
      .getGlobals()
      .then((list) => setGlobalNames(list.map((g) => g.name)))
      .catch(() => setGlobalNames([]));
  }, []);
  const [testProfileId, setTestProfileId] = useState<string>(() => {
    try {
      return localStorage.getItem(TEST_PROFILE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const supportedProfiles = useMemo(
    () =>
      profiles.filter(
        (p) => p.browser === "camoufox" || p.browser === "walnut",
      ),
    [profiles],
  );
  const testProfile = supportedProfiles.find((p) => p.id === testProfileId);

  const dirty = draft !== null && !sameScenario(draft, saved);

  const loadScenarios = useCallback(async () => {
    try {
      const list = await automationApi.listScenarios();
      setScenarios(list);
      return list;
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
      return null;
    }
  }, [t]);

  const select = useCallback((scenario: Scenario | null) => {
    setSelectedId(scenario?.id ?? null);
    setDraft(scenario ? structuredClone(scenario) : null);
    setSaved(scenario ? structuredClone(scenario) : null);
    setSelectedSteps(new Set());
    setVersions(trackVersion(scenario));
    setHistory(emptyHistory<Step[]>());
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void (async () => {
      const list = await loadScenarios();
      if (!list) return;
      setSelectedId((current) => {
        if (current && list.some((s) => s.id === current)) return current;
        const first = list[0] ?? null;
        setDraft(first ? structuredClone(first) : null);
        setSaved(first ? structuredClone(first) : null);
        setVersions(trackVersion(first));
        return first?.id ?? null;
      });
    })();
    void automationApi
      .listRuns()
      .then(setRuns)
      .catch(() => undefined);
  }, [isOpen, loadScenarios]);

  useEffect(() => {
    if (!isOpen) return;
    const unlisten = listen<RunState>(RUN_UPDATED_EVENT, (event) => {
      const run = event.payload;
      setRuns((prev) => {
        const index = prev.findIndex((r) => r.id === run.id);
        if (index === -1) return [run, ...prev];
        const next = [...prev];
        next[index] = run;
        return next;
      });
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [isOpen]);

  const save = useCallback(
    async (quiet = false): Promise<Scenario | null> => {
      if (!draft) return null;
      setSaving(true);
      try {
        const stored = await automationApi.saveScenario({
          ...draft,
          name: draft.name.trim() || t("automation.untitled"),
        });
        setScenarios((prev) => {
          const index = prev.findIndex((s) => s.id === stored.id);
          if (index === -1) return [stored, ...prev];
          const next = [...prev];
          next[index] = stored;
          return next;
        });
        select(stored);
        if (!quiet) showSuccessToast(t("automation.saved"));
        return stored;
      } catch (error) {
        showErrorToast(translateBackendError(t, error));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [draft, select, t],
  );

  const undo = useCallback(() => {
    if (!draft) return;
    const result = undoEdit(history, draft.steps);
    if (!result) return;
    setHistory(result.history);
    setDraft({ ...draft, steps: result.value });
  }, [draft, history]);

  const redo = useCallback(() => {
    if (!draft) return;
    const result = redoEdit(history, draft.steps);
    if (!result) return;
    setHistory(result.history);
    setDraft({ ...draft, steps: result.value });
  }, [draft, history]);

  // Ctrl+S saves from anywhere; Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo and redo
  // block edits. Inside a text field the browser keeps its own undo.
  useEffect(() => {
    if (tab !== "scenarios" || !draft) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (dirty && !saving) void save();
        return;
      }
      if (key === "f") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, draft, dirty, saving, save, undo, redo]);

  const actionLabel = useCallback(
    (type: string) => t(`automation.actions.${type}.title`),
    [t],
  );
  const stepMatches = useMemo(
    () =>
      draft && stepQuery.trim()
        ? matchSteps(draft.steps, stepQuery, actionLabel)
        : [],
    [draft, stepQuery, actionLabel],
  );
  const matchSet = useMemo(
    () => (stepQuery.trim() ? new Set(stepMatches) : null),
    [stepMatches, stepQuery],
  );
  const knownVariables = useMemo(
    () =>
      draft
        ? collectVariables(draft.steps, [
            ...Object.keys(draft.variables ?? {}),
            ...globalNames,
          ])
        : [],
    [draft, globalNames],
  );

  // Esc drops the block selection.
  useEffect(() => {
    if (selectedSteps.size === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedSteps(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedSteps]);

  const jumpToMatch = (direction: 1 | -1) => {
    if (stepMatches.length === 0) return;
    const next =
      matchCursor < 0
        ? direction > 0
          ? 0
          : stepMatches.length - 1
        : (matchCursor + direction + stepMatches.length) % stepMatches.length;
    setMatchCursor(next);
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    document
      .querySelector(`[data-step-id="${CSS.escape(stepMatches[next])}"]`)
      ?.scrollIntoView({
        block: "center",
        behavior: reduce ? "auto" : "smooth",
      });
  };

  const toggleSelect = (id: string) =>
    setSelectedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const bulkEdit = (edit: (steps: Step[]) => Step[], clear = false) => {
    if (!draft) return;
    changeSteps(edit(draft.steps));
    if (clear) setSelectedSteps(new Set());
  };

  const wrapSelected = (type: "loop" | "try") => {
    if (!draft) return;
    const next = wrapMany(
      draft.steps,
      [...selectedSteps],
      createStep(type),
      "steps",
    );
    if (next === draft.steps) {
      showErrorToast(t("automation.bulk.wrapHint"));
      return;
    }
    changeSteps(next);
    setSelectedSteps(new Set());
  };

  const runFrom = (id: string) => {
    if (!draft) return;
    const index = topLevelIndex(draft.steps, id);
    if (index >= 0) void openRun(index + 1);
  };

  // Blocks that would fail on the first run: empty required field or a
  // condition block without a condition. Shown above the list, not at run time.
  const issues = useMemo(
    () => (draft ? validateSteps(draft.steps, actionSpec) : []),
    [draft],
  );

  const changeSteps = (steps: Step[]) => {
    if (!draft) return;
    setHistory((current) => recordEdit(current, draft.steps, Date.now()));
    setDraft({ ...draft, steps });
  };

  const switchTo = async (scenario: Scenario) => {
    if (dirty && !(await save(true))) return;
    select(scenario);
  };

  const createNew = async (scenario: Scenario) => {
    if (dirty && !(await save(true))) return;
    try {
      const stored = await automationApi.saveScenario(scenario);
      setScenarios((prev) => [stored, ...prev]);
      select(stored);
      setTab("scenarios");
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const duplicate = async () => {
    if (!selectedId) return;
    if (dirty && !(await save(true))) return;
    try {
      const copy = await automationApi.duplicateScenario(selectedId);
      setScenarios((prev) => [copy, ...prev]);
      select(copy);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const importFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!picked || typeof picked !== "string") return;
      if (dirty && !(await save(true))) return;
      const json = await readTextFile(picked);
      const imported = await automationApi.importScenarios(json);
      await loadScenarios();
      if (imported[0]) select(imported[0]);
      showSuccessToast(t("automation.imported", { count: imported.length }));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const exportFile = async () => {
    if (!selectedId) return;
    try {
      const current = dirty ? await save(true) : saved;
      if (!current) return;
      const json = await automationApi.exportScenario(current.id);
      const path = await saveDialog({
        defaultPath: `${current.name.replace(/[\\/:*?"<>|]+/g, "_") || "scenario"}.json`,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      await writeTextFile(path, json);
      showSuccessToast(t("automation.exported"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await automationApi.deleteScenario(deleting.id);
      const list = scenarios.filter((s) => s.id !== deleting.id);
      setScenarios(list);
      if (selectedId === deleting.id) select(list[0] ?? null);
      setDeleting(null);
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const openRun = async (startStep?: number) => {
    const scenario = dirty ? await save(true) : saved;
    if (scenario) setRunContext({ scenario, startStep });
  };

  const prepareRetry = (run: RunState) => {
    const scenario = scenarios.find((item) => item.id === run.scenario_id);
    if (!scenario) {
      showErrorToast(t("automation.runs.retryScenarioMissing"));
      return;
    }
    setRunContext({
      scenario,
      retryProfiles: run.profiles
        .filter((p) => p.status === "failed")
        .map((p) => p.profile_id),
      retryHeadless: run.headless,
      retryConcurrency: run.concurrency,
    });
  };

  const visibleScenarios = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scenarios;
    return scenarios.filter((s) => s.name.toLowerCase().includes(q));
  }, [scenarios, query]);

  const runningCount = runs.filter((r) => r.status === "running").length;

  // Highlight the blocks being executed right now, Dolphin-style.
  const activeStepIds = useMemo(() => {
    const ids = new Set<string>();
    if (!draft) return ids;
    for (const run of runs) {
      if (run.status !== "running" || run.scenario_id !== draft.id) continue;
      for (const p of run.profiles) {
        if (p.status === "running" && p.current_step) ids.add(p.current_step);
      }
    }
    return ids;
  }, [runs, draft]);

  const chooseTestProfile = (id: string) => {
    setTestProfileId(id);
    try {
      localStorage.setItem(TEST_PROFILE_KEY, id);
    } catch {
      // Not remembered; still used for this session.
    }
  };

  // The editor's helpers work in the chosen test profile's browser.
  const tools = useMemo<StepTools>(() => {
    if (!testProfile) return {};
    return {
      pickSelector: async () => {
        const toastId = `pick-${Date.now()}`;
        showToast({
          id: toastId,
          type: "info",
          title: t("automation.tools.pickToast"),
          description: t("automation.tools.pickToastHint", {
            name: testProfile.name,
          }),
          duration: Number.POSITIVE_INFINITY,
        });
        try {
          const picked = await automationApi.pickElement(
            testProfile.id,
            t("automation.tools.pickBanner"),
          );
          return picked ? pickedSelector(picked) : null;
        } catch (error) {
          showErrorToast(translateBackendError(t, error));
          return null;
        } finally {
          dismissToast(toastId);
        }
      },
      runStep: async (step: Step) => {
        if (!draft) return;
        try {
          const run = await automationApi.startRun({
            scenario: { ...draft, steps: [step] },
            profile_ids: [testProfile.id],
            concurrency: 1,
            headless: false,
            close_browser: false,
          });
          setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
          const deadline = Date.now() + 10 * 60 * 1000;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            const state = await automationApi.getRun(run.id);
            if (!state.finished_at) continue;
            const result = state.profiles[0];
            if (result?.status === "success" || result?.status === "stopped") {
              const vars = Object.entries(result.variables ?? {})
                .filter(([, v]) => v !== "")
                .slice(0, 3)
                .map(
                  ([k, v]) =>
                    `${k} = ${v.length > 60 ? `${v.slice(0, 60)}…` : v}`,
                )
                .join("\n");
              showSuccessToast(t("automation.tools.stepDone"), {
                description: vars || undefined,
              });
            } else {
              showErrorToast(t("automation.tools.stepFailed"), {
                description: result?.error ?? undefined,
              });
            }
            return;
          }
        } catch (error) {
          showErrorToast(translateBackendError(t, error));
        }
      },
    };
  }, [testProfile, draft, t]);

  const applyAi = (mode: ApplyMode, result: Scenario) => {
    if (mode === "new" || !draft) {
      void createNew({ ...result, id: newStepId() });
      return;
    }
    if (mode === "replace") {
      setDraft({
        ...draft,
        description: result.description || draft.description,
        variables: { ...draft.variables, ...result.variables },
        steps: result.steps,
      });
    } else {
      setDraft({
        ...draft,
        variables: { ...result.variables, ...draft.variables },
        steps: [...draft.steps, ...result.steps],
      });
    }
    showSuccessToast(t("automation.ai.applied"));
  };

  const variables = Object.entries(draft?.variables ?? {});

  const setVariables = (entries: [string, string][]) => {
    if (!draft) return;
    setDraft({ ...draft, variables: Object.fromEntries(entries) });
  };

  const body = (
    <div className="@container flex min-h-0 w-full flex-1 flex-col">
      <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <AnimatedTabs
          value={tab}
          onValueChange={(v) => setTab(v as AutomationTab)}
        >
          <AnimatedTabsList>
            <AnimatedTabsTrigger value="scenarios">
              {t("automation.tabs.scenarios")}
              <span className="text-xs text-muted-foreground">
                {scenarios.length}
              </span>
            </AnimatedTabsTrigger>
            <AnimatedTabsTrigger value="runs">
              {t("automation.tabs.runs")}
              {runningCount > 0 && (
                <span className="size-1.5 rounded-full bg-primary" />
              )}
            </AnimatedTabsTrigger>
            <AnimatedTabsTrigger value="schedules">
              {t("automation.tabs.schedules")}
            </AnimatedTabsTrigger>
            <AnimatedTabsTrigger value="api">
              {t("automation.tabs.api")}
            </AnimatedTabsTrigger>
          </AnimatedTabsList>
        </AnimatedTabs>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="gap-2"
            onClick={() => setGlobalsOpen(true)}
          >
            {t("automation.globals.button")}
            {globalNames.length > 0 && (
              <span className="tabular-nums text-muted-foreground">
                {globalNames.length}
              </span>
            )}
          </Button>
          <GlobalsDialog
            open={globalsOpen}
            onOpenChange={setGlobalsOpen}
            onSaved={(list) => setGlobalNames(list.map((g) => g.name))}
          />
          <Button
            variant="soft"
            size="sm"
            className="gap-2"
            onClick={() => void importFile()}
          >
            <LuFileUp className="size-4" />
            {t("automation.import")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="gap-2">
                <LuPlus className="size-4" />
                {t("automation.newScenario")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem
                onSelect={() =>
                  void createNew(emptyScenario(t("automation.untitled")))
                }
              >
                {t("automation.blankScenario")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex-col items-start gap-0.5"
                onSelect={() => setAiOpen("new")}
              >
                <span className="flex items-center gap-1.5">
                  <LuSparkles className="size-3.5 text-primary" />
                  {t("automation.ai.menuItem")}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t("automation.ai.menuHint")}
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t("automation.fromTemplate")}
              </DropdownMenuLabel>
              {TEMPLATE_GROUPS.map((group) => (
                <DropdownMenuSub key={group.id}>
                  <DropdownMenuSubTrigger>
                    {t(`automation.templateGroups.${group.id}`)}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-w-80">
                    {group.ids.map((id) => (
                      <DropdownMenuItem
                        key={id}
                        className="flex-col items-start gap-0.5"
                        onSelect={() =>
                          void createNew(
                            templateScenario(
                              id,
                              t(`automation.templates.${id}.name`),
                            ),
                          )
                        }
                      >
                        <span>{t(`automation.templates.${id}.name`)}</span>
                        <span className="text-xs text-muted-foreground">
                          {t(`automation.templates.${id}.hint`)}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {tab === "runs" && (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <RunsPanel
            runs={runs}
            onRunsChange={setRuns}
            onPrepareRetry={prepareRetry}
          />
        </div>
      )}

      {tab === "schedules" && (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <SchedulesPanel scenarios={scenarios} refreshKey={schedulesKey} />
        </div>
      )}

      {tab === "api" && (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <AutomationApiPanel scenarioId={selectedId ?? undefined} />
        </div>
      )}

      {tab === "scenarios" && (
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-4 sm:grid-cols-[15rem_minmax(0,1fr)] sm:grid-rows-1">
          <div className="flex min-h-0 flex-col gap-2">
            <div className="relative">
              <LuSearch className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("automation.searchScenarios")}
                className="h-8 pl-8"
              />
            </div>
            <div className="max-h-24 min-h-0 flex-1 overflow-y-auto sm:max-h-none">
              {visibleScenarios.length === 0 ? (
                <p className="p-2 text-xs text-muted-foreground">
                  {t("automation.noScenarios")}
                </p>
              ) : (
                visibleScenarios.map((scenario) => (
                  <button
                    key={scenario.id}
                    type="button"
                    onClick={() => void switchTo(scenario)}
                    className={cn(
                      "flex w-full flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-accent/60",
                      scenario.id === selectedId && "bg-accent",
                    )}
                  >
                    <span className="w-full truncate text-sm font-medium">
                      {scenario.id === selectedId && draft
                        ? draft.name || t("automation.untitled")
                        : scenario.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t("automation.stepCount", {
                        count: countSteps(scenario.steps),
                      })}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          {draft ? (
            <div className="flex min-h-0 min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={t("automation.scenarioName")}
                  className="h-9 min-w-48 flex-1 font-medium"
                />
                <Button
                  size="sm"
                  variant="soft"
                  className="gap-2"
                  disabled={!dirty || saving}
                  onClick={() => void save()}
                  title="Ctrl+S"
                >
                  <LuSave className="size-4" />
                  {dirty ? t("automation.save") : t("automation.savedShort")}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  title={`${t("automation.undo")} (Ctrl+Z)`}
                  aria-label={t("automation.undo")}
                  disabled={history.past.length === 0}
                  onClick={undo}
                >
                  <LuUndo2 className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  title={`${t("automation.redo")} (Ctrl+Shift+Z)`}
                  aria-label={t("automation.redo")}
                  disabled={history.future.length === 0}
                  onClick={redo}
                >
                  <LuRedo2 className="size-4" />
                </Button>
                <RecorderButton
                  profiles={profiles}
                  onSteps={(steps) =>
                    setDraft((current) =>
                      current
                        ? { ...current, steps: [...current.steps, ...steps] }
                        : current,
                    )
                  }
                />
                <Button
                  size="sm"
                  variant="soft"
                  className="gap-2"
                  onClick={() => setAiOpen("edit")}
                >
                  <LuSparkles className="size-4 text-primary" />
                  {t("automation.ai.button")}
                </Button>
                <Button
                  size="sm"
                  className="gap-2"
                  disabled={draft.steps.length === 0}
                  onClick={() => void openRun()}
                >
                  <LuPlay className="size-4" />
                  {t("automation.runScenario")}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("automation.duplicate")}
                  title={t("automation.duplicate")}
                  onClick={() => void duplicate()}
                >
                  <LuCopy className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("automation.export")}
                  title={t("automation.export")}
                  onClick={() => void exportFile()}
                >
                  <LuDownload className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("automation.delete")}
                  title={t("automation.delete")}
                  onClick={() => {
                    const stored = scenarios.find((s) => s.id === draft.id);
                    if (stored) setDeleting(stored);
                  }}
                >
                  <LuTrash2 className="size-4" />
                </Button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                <div className="grid grid-cols-1 gap-4 pb-6">
                  <Textarea
                    value={draft.description ?? ""}
                    onChange={(e) =>
                      setDraft({ ...draft, description: e.target.value })
                    }
                    placeholder={t("automation.descriptionPlaceholder")}
                    className="min-h-12 text-sm"
                  />

                  <div className="grid gap-2 rounded-lg border p-3">
                    <div className="flex items-center justify-between">
                      <Label>{t("automation.variables")}</Label>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="gap-1.5"
                        onClick={() =>
                          setVariables([
                            ...variables,
                            [`var${variables.length + 1}`, ""],
                          ])
                        }
                      >
                        <LuPlus className="size-3.5" />
                        {t("automation.addVariable")}
                      </Button>
                    </div>
                    {variables.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("automation.variablesHint", { example: "{{name}}" })}
                      </p>
                    ) : (
                      variables.map(([key, value], index) => (
                        <div
                          key={index}
                          className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]"
                        >
                          <Input
                            value={key}
                            className="col-span-2 h-8 min-w-0 font-mono text-xs sm:col-span-1"
                            onChange={(e) => {
                              const next = [...variables];
                              next[index] = [
                                e.target.value.replace(/[^\w.-]/g, ""),
                                value,
                              ];
                              setVariables(next);
                            }}
                          />
                          <Textarea
                            value={value}
                            rows={value.includes("\n") ? 3 : 1}
                            className="min-h-8 min-w-0 py-1.5 font-mono text-xs"
                            onChange={(e) => {
                              const next = [...variables];
                              next[index] = [key, e.target.value];
                              setVariables(next);
                            }}
                          />
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8"
                            aria-label={t("automation.removeVariable")}
                            onClick={() =>
                              setVariables(
                                variables.filter((_, i) => i !== index),
                              )
                            }
                          >
                            <LuX className="size-3.5" />
                          </Button>
                        </div>
                      ))
                    )}
                    <p className="break-words text-xs text-muted-foreground">
                      {t("automation.templateHelp", {
                        example: "{{name}}",
                        builtins: TEMPLATE_BUILTINS,
                      })}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2">
                    <Label className="text-xs whitespace-nowrap">
                      {t("automation.tools.testProfile")}
                    </Label>
                    <Select
                      value={testProfile ? testProfile.id : "__none"}
                      onValueChange={(id) =>
                        chooseTestProfile(id === "__none" ? "" : id)
                      }
                    >
                      <SelectTrigger className="h-7 w-56 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">
                          {t("automation.tools.noTestProfile")}
                        </SelectItem>
                        {supportedProfiles.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="min-w-48 flex-1 text-xs text-muted-foreground">
                      {testProfile
                        ? t("automation.tools.testProfileHint")
                        : t("automation.tools.testProfileOff")}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-64 max-w-full">
                      <LuSearch
                        aria-hidden
                        className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        ref={searchRef}
                        value={stepQuery}
                        onChange={(event) => {
                          setStepQuery(event.target.value);
                          setMatchCursor(-1);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            jumpToMatch(event.shiftKey ? -1 : 1);
                          } else if (event.key === "Escape") {
                            setStepQuery("");
                          }
                        }}
                        placeholder={t("automation.stepSearch.placeholder")}
                        aria-label={t("automation.stepSearch.placeholder")}
                        className="h-8 pl-8 text-sm"
                        data-testid="step-search"
                      />
                    </div>
                    {stepQuery.trim() && (
                      <span
                        className={
                          stepMatches.length === 0
                            ? "text-xs text-destructive"
                            : "text-xs tabular-nums text-muted-foreground"
                        }
                      >
                        {stepMatches.length === 0
                          ? t("automation.stepSearch.none")
                          : t("automation.stepSearch.count", {
                              current: Math.max(matchCursor, 0) + 1,
                              count: stepMatches.length,
                            })}
                      </span>
                    )}
                    <div className="ml-auto flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={draft.steps.length === 0}
                        onClick={() =>
                          bulkEdit((steps) => setAllEnabled(steps, true))
                        }
                      >
                        {t("automation.bulk.enableAll")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={draft.steps.length === 0}
                        onClick={() =>
                          bulkEdit((steps) => setAllEnabled(steps, false))
                        }
                      >
                        {t("automation.bulk.disableAll")}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={versions.length === 0}
                            title={t("automation.versions.title")}
                          >
                            <LuHistory />
                            {t("automation.versions.button", {
                              count: versions.length,
                            })}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          className="max-h-80 w-80 overflow-y-auto"
                        >
                          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                            {t("automation.versions.diffHint")}
                          </DropdownMenuLabel>
                          {versions.map((version) => {
                            const diff = diffSteps(draft.steps, version.steps);
                            const same =
                              diff.added + diff.removed + diff.changed === 0;
                            return (
                              <DropdownMenuItem
                                key={version.at}
                                disabled={same}
                                onSelect={() =>
                                  changeSteps(structuredClone(version.steps))
                                }
                              >
                                <span className="flex-1 tabular-nums">
                                  {new Date(version.at).toLocaleString()}
                                </span>
                                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                  {same
                                    ? t("automation.versions.current")
                                    : `+${diff.added} −${diff.removed} ~${diff.changed}`}
                                </span>
                              </DropdownMenuItem>
                            );
                          })}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8"
                            title={t("automation.hotkeys.title")}
                            aria-label={t("automation.hotkeys.title")}
                          >
                            <LuKeyboard />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-72">
                          <DropdownMenuLabel className="text-xs">
                            {t("automation.hotkeys.title")}
                          </DropdownMenuLabel>
                          <div
                            key="Ctrl+S"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.save")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Ctrl+S
                            </kbd>
                          </div>
                          <div
                            key="Ctrl+Z"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.undo")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Ctrl+Z
                            </kbd>
                          </div>
                          <div
                            key="Ctrl+Shift+Z"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.redo")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Ctrl+Shift+Z
                            </kbd>
                          </div>
                          <div
                            key="Ctrl+F"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.search")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Ctrl+F
                            </kbd>
                          </div>
                          <div
                            key="Enter / Shift+Enter"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.nextMatch")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Enter / Shift+Enter
                            </kbd>
                          </div>
                          <div
                            key="Ctrl+click"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.select")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Ctrl+click
                            </kbd>
                          </div>
                          <div
                            key="Esc"
                            className="flex items-center justify-between gap-3 px-2 py-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t("automation.hotkeys.clear")}
                            </span>
                            <kbd className="rounded border px-1.5 font-mono text-[11px]">
                              Esc
                            </kbd>
                          </div>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  {selectedSteps.size > 0 && (
                    <div
                      className="flex flex-wrap items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 text-xs"
                      data-testid="step-bulk"
                    >
                      <span className="px-1 tabular-nums">
                        {t("automation.bulk.selected", {
                          count: selectedSteps.size,
                        })}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          bulkEdit((steps) =>
                            setEnabledFor(steps, selectedSteps, true),
                          )
                        }
                      >
                        {t("automation.bulk.enable")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          bulkEdit((steps) =>
                            setEnabledFor(steps, selectedSteps, false),
                          )
                        }
                      >
                        {t("automation.bulk.disable")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          bulkEdit((steps) =>
                            duplicateSteps(steps, selectedSteps, cloneStep),
                          )
                        }
                      >
                        {t("automation.bulk.duplicate")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title={t("automation.bulk.wrapHint")}
                        onClick={() => wrapSelected("loop")}
                      >
                        {t("automation.bulk.wrapLoop")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title={t("automation.bulk.wrapHint")}
                        onClick={() => wrapSelected("try")}
                      >
                        {t("automation.bulk.wrapTry")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        title={t("automation.bulk.deleteHint")}
                        onClick={() =>
                          bulkEdit(
                            (steps) => removeSteps(steps, selectedSteps),
                            true,
                          )
                        }
                      >
                        {t("automation.bulk.delete")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto"
                        onClick={() => setSelectedSteps(new Set())}
                      >
                        {t("automation.bulk.clear")}
                        <kbd className="ml-1 rounded border px-1 font-mono text-[10px]">
                          Esc
                        </kbd>
                      </Button>
                    </div>
                  )}
                  {issues.length > 0 && (
                    <div
                      className="flex flex-wrap items-center gap-x-1 gap-y-1 rounded-md border border-destructive/30 px-3 py-1.5 text-xs"
                      data-testid="step-issues"
                    >
                      <span className="mr-1 text-destructive">
                        {t("automation.issues.title", { count: issues.length })}
                      </span>
                      {issues.slice(0, 10).map((issue) => (
                        <button
                          key={issue.id}
                          type="button"
                          className="rounded px-1.5 py-0.5 tabular-nums text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                          title={issue.fields
                            .map((field) =>
                              t(`automation.fields.${field}`, {
                                defaultValue: field,
                              }),
                            )
                            .join(", ")}
                          onClick={() =>
                            document
                              .querySelector(`[data-step-id="${issue.id}"]`)
                              ?.scrollIntoView({
                                block: "center",
                                behavior: "smooth",
                              })
                          }
                        >
                          #{issue.position}{" "}
                          {t(`automation.actions.${issue.type}`, {
                            defaultValue: issue.type,
                          })}
                        </button>
                      ))}
                    </div>
                  )}
                  <StepToolsProvider
                    value={{
                      ...tools,
                      matches: matchSet,
                      selected: selectedSteps,
                      toggleSelect,
                      runFrom,
                      variables: knownVariables,
                    }}
                  >
                    <StepList
                      steps={draft.steps}
                      onChange={changeSteps}
                      activeStepIds={activeStepIds}
                    />
                  </StepToolsProvider>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-foreground/5 text-muted-foreground">
                <LuWorkflow className="size-6" />
              </span>
              <p className="text-sm font-medium">
                {t("automation.emptyTitle")}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t("automation.emptyHint")}
              </p>
              <Button
                size="sm"
                className="gap-2"
                onClick={() =>
                  void createNew(
                    templateScenario(
                      "cookieWarmup",
                      t("automation.templates.cookieWarmup.name"),
                    ),
                  )
                }
              >
                <LuPlus className="size-4" />
                {t("automation.templates.cookieWarmup.name")}
              </Button>
              <Button
                size="sm"
                variant="soft"
                className="gap-2"
                onClick={() => setAiOpen("new")}
              >
                <LuSparkles className="size-4" />
                {t("automation.ai.menuItem")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose} subPage={subPage}>
        <DialogContent className="flex max-h-[85vh] max-w-[min(80rem,calc(100%-4rem))] flex-col">
          {!subPage && (
            <DialogHeader>
              <DialogTitle>{t("automation.title")}</DialogTitle>
              <DialogDescription>
                {t("automation.description")}
              </DialogDescription>
            </DialogHeader>
          )}
          {body}
        </DialogContent>
      </Dialog>

      {runContext && (
        <RunScenarioDialog
          isOpen
          onClose={() => setRunContext(null)}
          scenario={runContext.scenario}
          initialProfiles={runContext.retryProfiles}
          initialHeadless={runContext.retryHeadless}
          initialConcurrency={runContext.retryConcurrency}
          initialStartStep={runContext.startStep}
          profiles={profiles}
          onStarted={(run) => {
            setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
            setTab("runs");
          }}
          onScheduled={() => {
            setSchedulesKey((k) => k + 1);
            setTab("schedules");
          }}
        />
      )}

      <AiScenarioDialog
        isOpen={aiOpen !== null}
        onClose={() => setAiOpen(null)}
        current={aiOpen === "edit" ? draft : null}
        onApply={applyAi}
      />

      <DeleteConfirmationDialog
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        title={t("automation.deleteTitle")}
        description={t("automation.deleteDescription", {
          name: deleting?.name ?? "",
        })}
      />
    </>
  );
}
