"use client";

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronDown,
  LuChevronRight,
  LuClipboardCopy,
  LuCpu,
  LuLoaderCircle,
  LuSparkles,
  LuTriangleAlert,
  LuWandSparkles,
} from "react-icons/lu";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { aiNeedsNoKey } from "@/lib/ai-provider";
import {
  type AiSettingsView,
  automationApi,
  countSteps,
  type LocalAi,
  newStepId,
  type Scenario,
  summarize,
} from "@/lib/automation";
import { flattenStepTree } from "@/lib/automation-tree";
import { translateBackendError } from "@/lib/backend-errors";
import { phraseToScenario } from "@/lib/phrase-steps";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";

/** OpenAI-compatible providers: free ones first, then those with a key. */
export const AI_PROVIDERS = [
  {
    id: "pollinations",
    url: "https://text.pollinations.ai/openai",
    model: "openai",
  },
  { id: "ollama", url: "http://localhost:11434/v1", model: "qwen2.5:7b" },
  { id: "lmstudio", url: "http://localhost:1234/v1", model: "local-model" },
  { id: "openai", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  {
    id: "openrouter",
    url: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
  },
  {
    id: "deepseek",
    url: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    id: "groq",
    url: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
  },
  {
    id: "gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.0-flash",
  },
  {
    id: "mistral",
    url: "https://api.mistral.ai/v1",
    model: "mistral-small-latest",
  },
] as const;

const FREE_PROVIDER = AI_PROVIDERS[0];

const EXAMPLES = ["warmup", "login", "search", "form"] as const;

export type ApplyMode = "new" | "replace" | "append";

interface AiScenarioDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The scenario open in the editor, if any. */
  current: Scenario | null;
  onApply: (mode: ApplyMode, scenario: Scenario) => void;
}

/** The AI settings block: provider, model and key. */
export function AiSettingsForm({
  onSaved,
}: {
  onSaved?: (view: AiSettingsView) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "detect" | null>(null);
  const [found, setFound] = useState<LocalAi[] | null>(null);

  const detect = async () => {
    setBusy("detect");
    try {
      setFound(await automationApi.aiDetect());
    } catch {
      setFound([]);
    } finally {
      setBusy(null);
    }
  };

  const pickModel = async (url: string, name: string) => {
    setBaseUrl(url);
    setModel(name);
    try {
      const next = await automationApi.aiSaveSettings(url, name, undefined);
      setView(next);
      onSaved?.(next);
      showSuccessToast(t("automation.ai.modelChosen", { model: name }));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  useEffect(() => {
    void automationApi
      .aiGetSettings()
      .then((v) => {
        setView(v);
        setBaseUrl(v.base_url);
        setModel(v.model);
      })
      .catch(() => undefined);
  }, []);

  const preset =
    AI_PROVIDERS.find((p) => baseUrl.trim().replace(/\/+$/, "") === p.url)
      ?.id ?? "custom";
  const noKey = aiNeedsNoKey(baseUrl);

  const save = async (): Promise<AiSettingsView | null> => {
    setBusy("save");
    try {
      const next = await automationApi.aiSaveSettings(
        baseUrl,
        model,
        apiKey.trim() ? apiKey.trim() : undefined,
      );
      setView(next);
      setApiKey("");
      onSaved?.(next);
      return next;
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    const saved = await save();
    if (!saved) return;
    setBusy("test");
    try {
      const reply = await automationApi.aiTest();
      showSuccessToast(t("automation.ai.testOk", { reply }));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <Label className="text-xs">{t("automation.ai.provider")}</Label>
        <Select
          value={preset}
          onValueChange={(id) => {
            const p = AI_PROVIDERS.find((x) => x.id === id);
            if (!p) return;
            setBaseUrl(p.url);
            setModel(p.model);
          }}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AI_PROVIDERS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {t(`automation.ai.providers.${p.id}`)}
              </SelectItem>
            ))}
            <SelectItem value="custom">
              {t("automation.ai.providers.custom")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="ai-base-url" className="text-xs">
            {t("automation.ai.baseUrl")}
          </Label>
          <Input
            id="ai-base-url"
            className="h-8 font-mono text-xs"
            value={baseUrl}
            placeholder="https://api.openai.com/v1"
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-model" className="text-xs">
            {t("automation.ai.model")}
          </Label>
          <Input
            id="ai-model"
            className="h-8 font-mono text-xs"
            value={model}
            placeholder="gpt-4o-mini"
            onChange={(e) => setModel(e.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="ai-key" className="text-xs">
          {t("automation.ai.apiKey")}
        </Label>
        <Input
          id="ai-key"
          type="password"
          autoComplete="off"
          className="h-8 font-mono text-xs"
          value={apiKey}
          placeholder={
            view?.has_key
              ? t("automation.ai.keySaved")
              : noKey
                ? t("automation.ai.noKeyNeeded")
                : t("automation.ai.keyPlaceholder")
          }
          onChange={(e) => setApiKey(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {noKey === "free"
            ? t("automation.ai.freeHint")
            : noKey === "local"
              ? t("automation.ai.localHint")
              : t("automation.ai.keyHint")}
        </p>
      </div>
      <div className="grid gap-2 rounded-md border border-dashed p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="gap-1.5"
            disabled={busy !== null}
            onClick={() => void detect()}
          >
            {busy === "detect" ? (
              <LuLoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <LuCpu className="size-3.5" />
            )}
            {t("automation.ai.detect")}
          </Button>
          <span className="text-xs text-muted-foreground">
            {t("automation.ai.detectHint")}
          </span>
        </div>
        {found && found.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {t("automation.ai.detectNone")}
          </p>
        )}
        {found?.map((server) => (
          <div key={server.base_url} className="grid gap-1">
            <p className="text-xs font-medium">
              {server.name}{" "}
              <span className="font-mono font-normal text-muted-foreground">
                {server.base_url}
              </span>
            </p>
            <div className="flex flex-wrap gap-1">
              {server.models.slice(0, 12).map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`cursor-pointer rounded-full border px-2 py-0.5 font-mono text-[11px] hover:bg-accent ${
                    baseUrl === server.base_url && model === name
                      ? "border-primary text-primary"
                      : "text-muted-foreground"
                  }`}
                  onClick={() => void pickModel(server.base_url, name)}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("automation.ai.keyBindingHint")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="soft"
          disabled={busy !== null}
          onClick={() => void save()}
        >
          {busy === "save" && <LuLoaderCircle className="animate-spin" />}
          {t("automation.ai.saveSettings")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null || !baseUrl.trim() || !model.trim()}
          onClick={() => void test()}
        >
          {busy === "test" && <LuLoaderCircle className="animate-spin" />}
          {t("automation.ai.test")}
        </Button>
        {view?.has_key && (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={busy !== null}
            onClick={async () => {
              try {
                const next = await automationApi.aiSaveSettings(
                  baseUrl,
                  model,
                  "",
                );
                setView(next);
                onSaved?.(next);
              } catch (error) {
                showErrorToast(translateBackendError(t, error));
              }
            }}
          >
            {t("automation.ai.removeKey")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Describe a task in words and get a scenario: generated by the configured
 * model, or by any chat (ChatGPT, Claude, DeepSeek...) through copy/paste.
 * The result is always shown before it touches the editor.
 */
export function AiScenarioDialog({
  isOpen,
  onClose,
  current,
  onApply,
}: AiScenarioDialogProps) {
  const { t } = useTranslation();
  const [task, setTask] = useState("");
  const [editCurrent, setEditCurrent] = useState(false);
  const [settings, setSettings] = useState<AiSettingsView | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [answer, setAnswer] = useState("");
  const [result, setResult] = useState<Scenario | null>(null);
  const [unknown, setUnknown] = useState<string[]>([]);
  const offline = task.trim() ? phraseToScenario(task) : null;

  useEffect(() => {
    if (!isOpen) return;
    setResult(null);
    setUnknown([]);
    void automationApi
      .aiGetSettings()
      .then((view) => {
        setSettings(view);
        setShowSettings(!view.configured);
      })
      .catch(() => undefined);
  }, [isOpen]);

  const hasCurrent = !!current && current.steps.length > 0;
  const currentJson =
    editCurrent && hasCurrent && current
      ? JSON.stringify(
          {
            name: current.name,
            description: current.description,
            variables: current.variables,
            steps: current.steps,
          },
          null,
          1,
        )
      : undefined;

  const buildOffline = () => {
    if (!offline || offline.steps.length === 0) {
      showErrorToast(t("automation.ai.offlineNothing"));
      return;
    }
    setUnknown(offline.unknown);
    setResult({
      id: newStepId(),
      name: offline.name,
      description: "",
      variables: offline.variables,
      steps: offline.steps,
    });
  };

  const enableFree = async () => {
    try {
      const view = await automationApi.aiSaveSettings(
        FREE_PROVIDER.url,
        FREE_PROVIDER.model,
        undefined,
      );
      setSettings(view);
      setShowSettings(false);
      showSuccessToast(t("automation.ai.freeEnabled"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const generate = async () => {
    if (!task.trim()) return;
    setGenerating(true);
    setUnknown([]);
    try {
      setResult(await automationApi.aiGenerate(task, currentJson));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    } finally {
      setGenerating(false);
    }
  };

  const copyPrompt = async () => {
    try {
      const prompt = await automationApi.aiPrompt(
        task.trim() || t("automation.ai.taskFallback"),
        currentJson,
      );
      await writeText(prompt);
      showSuccessToast(t("automation.ai.promptCopied"));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const readAnswer = async () => {
    if (!answer.trim()) return;
    try {
      setResult(await automationApi.aiParse(answer));
    } catch (error) {
      showErrorToast(translateBackendError(t, error));
    }
  };

  const apply = (mode: ApplyMode) => {
    if (!result) return;
    onApply(mode, result);
    setResult(null);
    setAnswer("");
    onClose();
  };

  const rows = result ? flattenStepTree(result.steps) : [];

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuSparkles className="size-4 text-primary" />
            {t("automation.ai.title")}
          </DialogTitle>
          <DialogDescription>
            {t("automation.ai.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 grid min-h-0 flex-1 gap-4 overflow-y-auto px-1">
          {result ? (
            <div className="grid gap-3">
              <div className="rounded-lg border p-3">
                <p className="text-sm font-medium">{result.name}</p>
                {result.description && (
                  <p className="text-xs text-muted-foreground">
                    {result.description}
                  </p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("automation.stepCount", {
                    count: countSteps(result.steps),
                  })}
                  {Object.keys(result.variables ?? {}).length > 0 &&
                    ` · ${t("automation.ai.variablesList", {
                      names: Object.keys(result.variables).join(", "),
                    })}`}
                </p>
              </div>
              <ol className="grid gap-1">
                {rows.map(({ step, depth, branch }, index) => (
                  <li
                    key={`${step.id}-${index}`}
                    className="flex min-w-0 items-baseline gap-2 text-xs"
                    style={{ paddingLeft: depth * 16 }}
                  >
                    {branch && (
                      <span className="shrink-0 text-muted-foreground">
                        {t(`automation.ai.branches.${branch}`)}:
                      </span>
                    )}
                    <span className="shrink-0 font-medium">
                      {step.label || t(`automation.actions.${step.type}.title`)}
                    </span>
                    <span className="truncate font-mono text-muted-foreground">
                      {summarize(step)}
                    </span>
                  </li>
                ))}
              </ol>
              {unknown.length > 0 && (
                <div className="grid gap-1 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
                  <p className="flex items-center gap-1.5 font-medium">
                    <LuTriangleAlert className="size-3.5 text-warning" />
                    {t("automation.ai.unknownTitle")}
                  </p>
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {unknown.map((phrase) => (
                      <li key={phrase}>{phrase}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {t("automation.ai.reviewHint")}
              </p>
            </div>
          ) : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="ai-task">{t("automation.ai.taskLabel")}</Label>
                <Textarea
                  id="ai-task"
                  rows={4}
                  value={task}
                  placeholder={t("automation.ai.taskPlaceholder")}
                  onChange={(e) => setTask(e.target.value)}
                />
                <div className="flex flex-wrap gap-1.5">
                  {EXAMPLES.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="cursor-pointer rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => setTask(t(`automation.ai.examples.${id}`))}
                    >
                      {t(`automation.ai.examples.${id}Title`)}
                    </button>
                  ))}
                </div>
                {hasCurrent && (
                  <div className="flex items-center gap-2 pt-1">
                    <Checkbox
                      id="ai-edit-current"
                      checked={editCurrent}
                      onCheckedChange={(c) => setEditCurrent(c === true)}
                    />
                    <Label
                      htmlFor="ai-edit-current"
                      className="cursor-pointer text-xs"
                    >
                      {t("automation.ai.editCurrent", {
                        name: current?.name ?? "",
                      })}
                    </Label>
                  </div>
                )}
              </div>

              <div
                className="grid gap-2 rounded-lg border p-3"
                data-slot="ai-offline"
              >
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  <LuWandSparkles className="size-4 text-primary" />
                  {t("automation.ai.wayOffline")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("automation.ai.wayOfflineHint")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="soft"
                    className="gap-2"
                    disabled={!offline || offline.steps.length === 0}
                    onClick={buildOffline}
                  >
                    <LuWandSparkles className="size-4" />
                    {t("automation.ai.buildOffline")}
                  </Button>
                  {offline && (
                    <span className="text-xs text-muted-foreground">
                      {t("automation.ai.offlineCount", {
                        count: countSteps(offline.steps),
                      })}
                      {offline.unknown.length > 0 &&
                        ` · ${t("automation.ai.offlineUnknown", {
                          count: offline.unknown.length,
                        })}`}
                    </span>
                  )}
                </div>
              </div>

              <div className="grid gap-2 rounded-lg border p-3">
                <p className="text-sm font-medium">
                  {t("automation.ai.wayApi")}
                </p>
                {settings?.configured ? (
                  <p className="text-xs text-muted-foreground">
                    {t("automation.ai.usingModel", {
                      model: settings.model,
                    })}
                  </p>
                ) : (
                  <div className="grid gap-2">
                    <p className="text-xs text-muted-foreground">
                      {t("automation.ai.notConfigured")}
                    </p>
                    <div>
                      <Button
                        size="sm"
                        variant="soft"
                        className="gap-2"
                        onClick={() => void enableFree()}
                      >
                        <LuSparkles className="size-4" />
                        {t("automation.ai.useFree")}
                      </Button>
                    </div>
                  </div>
                )}
                <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-muted-foreground">
                  {t("automation.ai.privacyWarning")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    className="gap-2"
                    disabled={
                      !settings?.configured || !task.trim() || generating
                    }
                    onClick={() => void generate()}
                  >
                    {generating ? (
                      <LuLoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <LuSparkles className="size-4" />
                    )}
                    {generating
                      ? aiNeedsNoKey(settings?.base_url ?? "") === "free"
                        ? t("automation.ai.generatingFree")
                        : t("automation.ai.generating")
                      : t("automation.ai.generate")}
                  </Button>
                  <button
                    type="button"
                    className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setShowSettings((v) => !v)}
                  >
                    {showSettings ? (
                      <LuChevronDown className="size-3.5" />
                    ) : (
                      <LuChevronRight className="size-3.5" />
                    )}
                    {t("automation.ai.settings")}
                  </button>
                </div>
                {showSettings && (
                  <div className="mt-1 border-t pt-3">
                    <AiSettingsForm onSaved={setSettings} />
                  </div>
                )}
              </div>

              <div className="grid gap-2 rounded-lg border p-3">
                <p className="text-sm font-medium">
                  {t("automation.ai.wayChat")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("automation.ai.wayChatHint")}
                </p>
                <div>
                  <Button
                    size="sm"
                    variant="soft"
                    className="gap-2"
                    onClick={() => void copyPrompt()}
                  >
                    <LuClipboardCopy className="size-4" />
                    {t("automation.ai.copyPrompt")}
                  </Button>
                </div>
                <Textarea
                  rows={4}
                  className="font-mono text-xs"
                  value={answer}
                  placeholder={t("automation.ai.answerPlaceholder")}
                  onChange={(e) => setAnswer(e.target.value)}
                />
                <div>
                  <Button
                    size="sm"
                    variant="soft"
                    disabled={!answer.trim()}
                    onClick={() => void readAnswer()}
                  >
                    {t("automation.ai.readAnswer")}
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          {result ? (
            <>
              <Button variant="ghost" onClick={() => setResult(null)}>
                {t("automation.ai.back")}
              </Button>
              {hasCurrent && (
                <>
                  <Button variant="soft" onClick={() => apply("append")}>
                    {t("automation.ai.applyAppend")}
                  </Button>
                  <Button variant="soft" onClick={() => apply("replace")}>
                    {t("automation.ai.applyReplace")}
                  </Button>
                </>
              )}
              <Button onClick={() => apply("new")}>
                {t("automation.ai.applyNew")}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              {t("common.buttons.close")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
