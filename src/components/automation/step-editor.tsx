"use client";

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowDown,
  LuArrowUp,
  LuChevronDown,
  LuChevronRight,
  LuClipboardPaste,
  LuCopy,
  LuCrosshair,
  LuEllipsis,
  LuGripVertical,
  LuLoaderCircle,
  LuPlay,
  LuPlus,
  LuTrash2,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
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
  ACTIONS,
  type ActionType,
  actionSpec,
  automationApi,
  CATEGORIES,
  CONDITION_KINDS,
  type Condition,
  type ConditionKind,
  cloneStep,
  createStep,
  type FieldSpec,
  type Scenario,
  type SelectorType,
  type Step,
  summarize,
} from "@/lib/automation";
import { unwrapStep, wrapStep } from "@/lib/automation-edit";
import {
  isSelfOrDescendant,
  moveStep,
  type StepBranch,
  type StepSlot,
} from "@/lib/automation-tree";
import { cn } from "@/lib/utils";

const SELECTOR_TYPES = ["css", "xpath", "text"] as const;

/**
 * Helpers the editor offers when a test profile is chosen: pick a selector
 * by clicking the element in the browser, and run a single block.
 */
export interface StepTools {
  /** Resolves with the picked selector, or null when cancelled. */
  pickSelector?: () => Promise<{
    selector: string;
    selector_type: SelectorType;
  } | null>;
  runStep?: (step: Step) => Promise<void>;
  /** Search: ids of matching blocks, or null while the search is empty. */
  matches?: ReadonlySet<string> | null;
  selected?: ReadonlySet<string>;
  toggleSelect?: (id: string) => void;
  /** Starts a run from the top-level block that holds this one. */
  runFrom?: (id: string) => void;
  /** Names offered by the {x} menu of text fields. */
  variables?: readonly string[];
}

const StepToolsContext = createContext<StepTools>({});

export const StepToolsProvider = StepToolsContext.Provider;

/** Block clipboard shared across scenarios and windows. */
const STEP_CLIPBOARD_KEY = "freenut.automation.clipboard";

function readStepClipboard(): Step | null {
  try {
    const raw = window.localStorage.getItem(STEP_CLIPBOARD_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (
      value &&
      typeof value === "object" &&
      ACTIONS.some((action) => action.type === (value as Step).type)
    ) {
      return value as Step;
    }
  } catch {
    // Unreadable or foreign clipboard content: treat as empty.
  }
  return null;
}

/**
 * Shared by every nested StepList of one scenario, so a block can be dragged
 * from any branch into any other branch (or the root) of the same tree.
 */
interface StepTree {
  root: Step[];
  setRoot: (steps: Step[]) => void;
  dragged: string | null;
  setDragged: (id: string | null) => void;
  slot: StepSlot | null;
  setSlot: (slot: StepSlot | null) => void;
  clipboard: Step | null;
  copyStep: (step: Step) => void;
}

const StepTreeContext = createContext<StepTree | null>(null);

const sameSlot = (a: StepSlot | null, b: StepSlot) =>
  !!a &&
  a.parentId === b.parentId &&
  a.branch === b.branch &&
  a.index === b.index;

function PickButton({
  onPicked,
}: {
  onPicked: (picked: { selector: string; selector_type: SelectorType }) => void;
}) {
  const { t } = useTranslation();
  const { pickSelector } = useContext(StepToolsContext);
  const [busy, setBusy] = useState(false);
  if (!pickSelector) return null;
  return (
    <Button
      type="button"
      variant="soft"
      size="icon"
      className="size-8 shrink-0"
      disabled={busy}
      title={t("automation.tools.pick")}
      aria-label={t("automation.tools.pick")}
      onClick={async () => {
        setBusy(true);
        try {
          const picked = await pickSelector();
          if (picked) onPicked(picked);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <LuLoaderCircle className="animate-spin" /> : <LuCrosshair />}
    </Button>
  );
}

function AddStepMenu({
  onAdd,
  onPaste,
  compact = false,
  inline = false,
}: {
  onAdd: (type: ActionType) => void;
  onPaste?: () => void;
  compact?: boolean;
  /** Small round "+" shown between blocks on hover. */
  inline?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {inline ? (
          <Button
            variant="soft"
            size="icon"
            className="size-5 rounded-full opacity-0 shadow-sm transition-opacity group-hover/insert:opacity-100 group-focus-within/insert:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [&_svg]:size-3"
            title={t("automation.insertHere")}
            aria-label={t("automation.insertHere")}
          >
            <LuPlus />
          </Button>
        ) : (
          <Button
            variant={compact ? "subtle" : "soft"}
            size="sm"
            className={cn(compact && "h-7 text-xs")}
          >
            <LuPlus />
            {t("automation.addStep")}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={inline ? "center" : "start"}
        className="max-h-[60vh] w-64 overflow-y-auto"
      >
        {onPaste && (
          <>
            <DropdownMenuItem onSelect={onPaste}>
              <LuClipboardPaste />
              {t("automation.pasteHere")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {CATEGORIES.map((category, index) => (
          <div key={category}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t(`automation.categories.${category}`)}
            </DropdownMenuLabel>
            {ACTIONS.filter((a) => a.category === category).map((action) => (
              <DropdownMenuItem
                key={action.type}
                onSelect={() => onAdd(action.type)}
              >
                <div className="grid">
                  <span>{t(`automation.actions.${action.type}.title`)}</span>
                  <span className="text-xs text-muted-foreground">
                    {t(`automation.actions.${action.type}.hint`)}
                  </span>
                </div>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ScenarioSelect({
  id,
  value,
  onChange,
  onScenario,
}: {
  id: string;
  value: string;
  onChange: (value: unknown) => void;
  /** Gets the whole picked scenario instead of onChange, when given. */
  onScenario?: (scenario: Scenario) => void;
}) {
  const { t } = useTranslation();
  const [items, setItems] = useState<Scenario[]>([]);
  useEffect(() => {
    let cancelled = false;
    automationApi
      .listScenarios()
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const known = items.some((i) => i.id === value);
  return (
    <Select
      value={value || "__none"}
      onValueChange={(next) => {
        const picked = items.find((i) => i.id === next);
        if (picked && onScenario) onScenario(picked);
        else onChange(next === "__none" ? "" : next);
      }}
    >
      <SelectTrigger id={id} className="h-8 w-full text-xs">
        <SelectValue placeholder={t("automation.fields.subScenarioPick")} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__none">—</SelectItem>
        {value && !known && <SelectItem value={value}>{value}</SelectItem>}
        {items.map((i) => (
          <SelectItem key={i.id} value={i.id}>
            {i.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function VariableMenu({
  names,
  onInsert,
}: {
  names: readonly string[];
  onInsert: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 shrink-0 font-mono text-xs"
          title={t("automation.insertVariable")}
          aria-label={t("automation.insertVariable")}
        >
          {"{x}"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-64 w-56 overflow-y-auto"
      >
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t("automation.insertVariable")}
        </DropdownMenuLabel>
        {names.map((name) => (
          <DropdownMenuItem
            key={name}
            className="font-mono text-xs"
            onSelect={() => onInsert(name)}
          >
            {`{{${name}}}`}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FieldEditor({
  field,
  value,
  onChange,
  idPrefix,
  onPicked,
  onScenario,
}: {
  field: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  idPrefix: string;
  /** "run_scenario": the picked child scenario, to list its variables. */
  onScenario?: (scenario: Scenario) => void;
  /** Selector fields: the element picker's result. */
  onPicked?: (picked: {
    selector: string;
    selector_type: SelectorType;
  }) => void;
}) {
  const { t } = useTranslation();
  const { variables } = useContext(StepToolsContext);
  const id = `${idPrefix}-${field.key}`;
  const label = t(`automation.fields.${field.label}`);
  if (field.kind === "boolean") {
    return (
      <div className="flex items-center gap-2 self-end pb-2">
        <Checkbox
          id={id}
          checked={
            value === undefined ? field.default === true : value === true
          }
          onCheckedChange={(checked) => onChange(checked === true)}
        />
        <Label htmlFor={id} className="cursor-pointer text-xs">
          {label}
        </Label>
      </div>
    );
  }
  const text =
    value === undefined || value === null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value);
  let control: React.ReactNode;
  switch (field.kind) {
    case "selector_type":
    case "select": {
      const options =
        field.kind === "selector_type" ? [...SELECTOR_TYPES] : field.options;
      control = (
        <Select
          value={text || "__none"}
          onValueChange={(next) =>
            onChange(next === "__none" ? undefined : next)
          }
        >
          <SelectTrigger id={id} className="h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(options ?? []).map((option) => (
              <SelectItem key={option || "__none"} value={option || "__none"}>
                {field.kind === "selector_type"
                  ? t(`automation.selectorTypes.${option}`)
                  : option
                    ? t(`automation.options.${option}`, {
                        defaultValue: option,
                      })
                    : "—"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      break;
    }
    case "number":
      control = (
        <Input
          id={id}
          type="number"
          className="h-8 text-xs"
          placeholder={field.placeholder}
          value={text}
          onChange={(e) =>
            onChange(e.target.value === "" ? undefined : Number(e.target.value))
          }
        />
      );
      break;
    case "scenario":
      control = (
        <ScenarioSelect
          id={id}
          value={text}
          onChange={onChange}
          onScenario={onScenario}
        />
      );
      break;
    case "textarea":
    case "code":
    case "headers":
      control = (
        <Textarea
          id={id}
          rows={field.kind === "textarea" ? 2 : 4}
          spellCheck={false}
          className={cn(
            "min-h-0 text-xs",
            field.kind !== "textarea" && "font-mono",
          )}
          placeholder={
            field.kind === "headers"
              ? '{ "Content-Type": "application/json" }'
              : field.placeholder
          }
          value={text}
          onChange={(e) => {
            if (field.kind !== "headers") {
              onChange(e.target.value);
              return;
            }
            try {
              const parsed = e.target.value.trim()
                ? JSON.parse(e.target.value)
                : undefined;
              onChange(parsed);
            } catch {
              // Keep typing; only valid JSON is stored.
            }
          }}
        />
      );
      break;
    default:
      control = (
        <Input
          id={id}
          className="h-8 text-xs"
          placeholder={field.placeholder}
          value={text}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      if (onPicked) {
        control = (
          <div className="flex gap-1.5">
            {control}
            <PickButton onPicked={onPicked} />
          </div>
        );
      }
  }
  if (
    variables &&
    variables.length > 0 &&
    field.key !== "save_as" &&
    (field.kind === "text" ||
      field.kind === "textarea" ||
      field.kind === "code")
  ) {
    const current = typeof value === "string" ? value : "";
    control = (
      <div className="flex items-start gap-1.5">
        <div className="min-w-0 flex-1">{control}</div>
        <VariableMenu
          names={variables}
          onInsert={(name) => onChange(`${current}{{${name}}}`)}
        />
      </div>
    );
  }

  const wide =
    field.kind === "textarea" ||
    field.kind === "code" ||
    field.kind === "headers" ||
    field.key === "selector" ||
    field.key === "url";
  return (
    <div className={cn("grid gap-1", wide && "col-span-full")}>
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
        {field.required && <span className="text-destructive"> *</span>}
      </Label>
      {control}
    </div>
  );
}

function ConditionEditor({
  condition,
  onChange,
  idPrefix,
}: {
  condition: Condition;
  onChange: (condition: Condition) => void;
  idPrefix: string;
}) {
  const { t } = useTranslation();
  const kind = condition.kind;
  const set = (key: keyof Condition, value: unknown) =>
    onChange({ ...condition, [key]: value });
  const input = (key: keyof Condition, labelKey: string, mono = false) => (
    <div className="grid gap-1">
      <Label
        htmlFor={`${idPrefix}-c-${key}`}
        className="text-xs text-muted-foreground"
      >
        {t(`automation.fields.${labelKey}`)}
      </Label>
      <Input
        id={`${idPrefix}-c-${key}`}
        className={cn("h-8 text-xs", mono && "font-mono")}
        value={(condition[key] as string | undefined) ?? ""}
        onChange={(e) => set(key, e.target.value)}
      />
    </div>
  );
  return (
    <div className="col-span-full grid gap-2 rounded-md border border-dashed p-2 sm:grid-cols-2">
      <div className="grid gap-1">
        <Label className="text-xs text-muted-foreground">
          {t("automation.fields.condition")}
        </Label>
        <Select
          value={kind}
          onValueChange={(next) =>
            onChange({
              kind: next as ConditionKind,
              selector_type: "css",
            })
          }
        >
          <SelectTrigger className="h-8 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CONDITION_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`automation.conditions.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {(kind === "element_exists" || kind === "element_visible") && (
        <>
          <div className="grid gap-1">
            <Label
              htmlFor={`${idPrefix}-c-selector`}
              className="text-xs text-muted-foreground"
            >
              {t("automation.fields.selector")}
            </Label>
            <div className="flex gap-1.5">
              <Input
                id={`${idPrefix}-c-selector`}
                className="h-8 font-mono text-xs"
                value={condition.selector ?? ""}
                onChange={(e) => set("selector", e.target.value)}
              />
              <PickButton
                onPicked={(picked) =>
                  onChange({
                    ...condition,
                    selector: picked.selector,
                    selector_type: picked.selector_type,
                  })
                }
              />
            </div>
          </div>
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">
              {t("automation.fields.selectorType")}
            </Label>
            <Select
              value={condition.selector_type ?? "css"}
              onValueChange={(next) => set("selector_type", next)}
            >
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SELECTOR_TYPES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(`automation.selectorTypes.${s}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      )}
      {kind === "text_on_page" && input("text", "text")}
      {kind === "url_contains" && input("value", "urlContains")}
      {(kind === "variable_equals" ||
        kind === "variable_contains" ||
        kind === "variable_matches" ||
        kind === "variable_not_empty") &&
        input("variable", "variableName")}
      {kind === "variable_matches" &&
        input("pattern", "transformPattern", true)}
      {(kind === "variable_equals" || kind === "variable_contains") &&
        input("value", "value")}
      {kind === "script" && input("script", "script", true)}
    </div>
  );
}

interface StepListProps {
  steps: Step[];
  onChange: (steps: Step[]) => void;
  depth?: number;
  activeStepIds?: Set<string>;
  /** Owning block (null = scenario root) and its branch, for drag & drop. */
  parentId?: string | null;
  branch?: StepBranch | null;
}

export function StepList(props: StepListProps) {
  const tree = useContext(StepTreeContext);
  if (tree) return <StepListBody {...props} tree={tree} />;
  return <StepTreeRoot {...props} />;
}

function StepTreeRoot(props: StepListProps) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [slot, setSlot] = useState<StepSlot | null>(null);
  const [clipboard, setClipboard] = useState<Step | null>(() =>
    readStepClipboard(),
  );
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STEP_CLIPBOARD_KEY) setClipboard(readStepClipboard());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    if (!dragged) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDragged(null);
      setSlot(null);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [dragged]);
  const tree: StepTree = {
    root: props.steps,
    setRoot: props.onChange,
    dragged,
    setDragged,
    slot,
    setSlot,
    clipboard,
    copyStep: (step) => {
      try {
        window.localStorage.setItem(STEP_CLIPBOARD_KEY, JSON.stringify(step));
      } catch {
        // Storage disabled or full: keep the in-memory copy only.
      }
      setClipboard(step);
    },
  };
  return (
    <StepTreeContext.Provider value={tree}>
      <StepListBody {...props} parentId={null} branch={null} tree={tree} />
    </StepTreeContext.Provider>
  );
}

/** Gap between blocks: drop target, drop indicator and "insert here" menu. */
function InsertPoint({
  active,
  dragging,
  onDragOver,
  onDrop,
  onAdd,
  onPaste,
}: {
  active: boolean;
  dragging: boolean;
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
  onAdd: (type: ActionType) => void;
  onPaste?: () => void;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only drop zone; the arrow buttons and block menu provide keyboard equivalents.
    <div
      className={cn(
        "group/insert relative -my-1 h-4 shrink-0",
        dragging && "h-5",
      )}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-x-2 top-1/2 h-px -translate-y-1/2 bg-border opacity-0 transition-opacity group-hover/insert:opacity-100",
          dragging && "hidden",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-primary opacity-0 transition-opacity",
          active && "opacity-100",
        )}
      />
      {!dragging && (
        <div className="absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
          <AddStepMenu inline onAdd={onAdd} onPaste={onPaste} />
        </div>
      )}
    </div>
  );
}

function StepListBody({
  steps,
  onChange,
  depth = 0,
  activeStepIds,
  parentId = null,
  branch = null,
  tree,
}: StepListProps & { tree: StepTree }) {
  const { t } = useTranslation();
  const slotAt = (index: number): StepSlot => ({ parentId, branch, index });
  // A block cannot be dropped into its own branches.
  const canDrop = (id: string | null): id is string =>
    !!id && !(parentId && isSelfOrDescendant(tree.root, id, parentId));
  const update = (index: number, step: Step) => {
    const next = [...steps];
    next[index] = step;
    onChange(next);
  };
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  const insertAt = (index: number, step: Step) => {
    const next = [...steps];
    next.splice(index, 0, step);
    onChange(next);
  };
  const pasteAt = (index: number) =>
    tree.clipboard
      ? () => insertAt(index, cloneStep(tree.clipboard as Step))
      : undefined;
  const over = (event: React.DragEvent, index: number) => {
    if (!canDrop(tree.dragged)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const target = slotAt(index);
    if (!sameSlot(tree.slot, target)) tree.setSlot(target);
  };
  const drop = (event: React.DragEvent, index: number) => {
    const id = tree.dragged;
    if (!canDrop(id)) return;
    event.preventDefault();
    event.stopPropagation();
    tree.setRoot(moveStep(tree.root, id, slotAt(index)));
    tree.setDragged(null);
    tree.setSlot(null);
  };
  // Upper part of a block = before it, the rest = after it. Tall containers
  // use their header, so hovering their body never flips the side.
  const sideIndex = (event: React.DragEvent<HTMLElement>, index: number) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const pivot = rect.top + Math.min(rect.height, 72) / 2;
    return event.clientY > pivot ? index + 1 : index;
  };
  const gap = (index: number) => (
    <InsertPoint
      key={`gap-${index}`}
      active={!!tree.dragged && sameSlot(tree.slot, slotAt(index))}
      dragging={!!tree.dragged}
      onDragOver={(event) => over(event, index)}
      onDrop={(event) => drop(event, index)}
      onAdd={(type) => insertAt(index, createStep(type))}
      onPaste={pasteAt(index)}
    />
  );
  return (
    <div
      className={cn("flex min-w-0 flex-col", depth > 0 && "border-l-2 pl-3")}
    >
      {steps.length === 0 && (
        // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only drop zone for empty branches.
        <div
          className={cn(
            "rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground transition-colors",
            tree.dragged &&
              canDrop(tree.dragged) &&
              sameSlot(tree.slot, slotAt(0)) &&
              "border-primary bg-primary/5 text-foreground",
          )}
          onDragOver={(event) => over(event, 0)}
          onDrop={(event) => drop(event, 0)}
        >
          {tree.dragged && canDrop(tree.dragged)
            ? t("automation.dropHere")
            : t("automation.noStepsHere")}
        </div>
      )}
      {steps.map((step, index) => (
        <Fragment key={step.id}>
          {gap(index)}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-only drop target; arrow buttons provide an equivalent. */}
          <div
            className={cn(
              "min-w-0 rounded-lg transition-opacity",
              tree.dragged === step.id && "opacity-50",
            )}
            onDragOver={(event) => {
              if (tree.dragged === step.id) {
                event.stopPropagation();
                return;
              }
              over(event, sideIndex(event, index));
            }}
            onDrop={(event) => {
              if (tree.dragged === step.id) return;
              drop(event, sideIndex(event, index));
            }}
          >
            <StepCard
              step={step}
              number={index + 1}
              depth={depth}
              active={activeStepIds?.has(step.id) ?? false}
              activeStepIds={activeStepIds}
              onChange={(s) => update(index, s)}
              onMoveUp={index > 0 ? () => move(index, -1) : undefined}
              onMoveDown={
                index < steps.length - 1 ? () => move(index, 1) : undefined
              }
              onDragStart={(event) => {
                event.stopPropagation();
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", step.id);
                tree.setDragged(step.id);
              }}
              onDragEnd={(event) => {
                event.stopPropagation();
                tree.setDragged(null);
                tree.setSlot(null);
              }}
              onDuplicate={() => insertAt(index + 1, cloneStep(step))}
              onCopy={() => tree.copyStep(step)}
              onPaste={
                tree.clipboard
                  ? (where) =>
                      insertAt(
                        where === "above" ? index : index + 1,
                        cloneStep(tree.clipboard as Step),
                      )
                  : undefined
              }
              onDelete={() => onChange(steps.filter((_, i) => i !== index))}
            />
          </div>
        </Fragment>
      ))}
      {steps.length > 0 && gap(steps.length)}
      <div className="pt-1">
        <AddStepMenu
          compact={depth > 0}
          onAdd={(type) => onChange([...steps, createStep(type)])}
          onPaste={pasteAt(steps.length)}
        />
      </div>
    </div>
  );
}

function StepCard({
  step,
  number,
  depth,
  active,
  activeStepIds,
  onChange,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragEnd,
  onDuplicate,
  onCopy,
  onPaste,
  onDelete,
}: {
  step: Step;
  number: number;
  depth: number;
  active: boolean;
  activeStepIds?: Set<string>;
  onChange: (step: Step) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: (event: React.DragEvent<HTMLDivElement>) => void;
  onDuplicate: () => void;
  onCopy: () => void;
  onPaste?: (where: "above" | "below") => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { runStep, matches, selected, toggleSelect, runFrom } =
    useContext(StepToolsContext);
  const tree = useContext(StepTreeContext);
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (expandTimer.current) clearTimeout(expandTimer.current);
    },
    [],
  );
  const [running, setRunning] = useState(false);
  // WebKit/Firefox do not start a drag from a <button>; the grip arms the whole
  // card instead, so the drag image is the block and not a 28px icon.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const disarm = () => setArmed(false);
    window.addEventListener("pointerup", disarm);
    return () => window.removeEventListener("pointerup", disarm);
  }, [armed]);
  const spec = actionSpec(step.type);
  const [open, setOpen] = useState(
    () =>
      spec.fields.some((f) => f.required && !step[f.key]) || !!spec.children,
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Picking the child of "run_scenario" lists its variables in "set" with
  // their defaults (only when "set" is empty), so no names to remember.
  const pickScenario = (child: Scenario) => {
    const next: Step = { ...step, scenario_id: child.id };
    const vars = child.variables ?? {};
    const names = Object.keys(vars);
    if (!String(step.set ?? "").trim() && names.length > 0) {
      next.set = names.map((name) => `${name}=${vars[name] ?? ""}`).join("\n");
    }
    onChange(next);
  };
  const set = (key: string, value: unknown) => {
    const next: Step = { ...step };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    onChange(next);
  };
  const applyPicked = (picked: {
    selector: string;
    selector_type: SelectorType;
  }) => {
    const next: Step = { ...step, selector: picked.selector };
    if (spec.fields.some((f) => f.key === "selector_type")) {
      next.selector_type = picked.selector_type;
    }
    onChange(next);
  };
  const basic = spec.fields.filter((f) => !f.advanced);
  const advanced = spec.fields.filter((f) => f.advanced);
  const summary = summarize(step);
  const disabled = step.enabled === false;
  const stopExpand = () => {
    if (expandTimer.current) clearTimeout(expandTimer.current);
    expandTimer.current = null;
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: opens a collapsed container while a block is dragged over it.
    <div
      data-step-id={step.id}
      data-selected={selected?.has(step.id) ? "true" : undefined}
      onMouseDown={(event) => {
        // Ctrl/Cmd+click on the free area of a block adds it to the selection.
        if (!toggleSelect || !(event.ctrlKey || event.metaKey)) return;
        const target = event.target as HTMLElement;
        if (
          target.closest(
            "button, a, input, textarea, select, [role='combobox'], [contenteditable='true']",
          )
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        toggleSelect(step.id);
      }}
      className={cn(
        "rounded-lg border bg-card transition-colors",
        matches && !matches.has(step.id) && "opacity-40",
        matches?.has(step.id) && "ring-2 ring-primary/40",
        selected?.has(step.id) && "border-primary bg-primary/5",
        disabled && "opacity-60",
        active && "border-primary ring-1 ring-primary",
      )}
      onDragEnter={() => {
        if (
          !tree?.dragged ||
          tree.dragged === step.id ||
          open ||
          !spec.children ||
          expandTimer.current
        )
          return;
        expandTimer.current = setTimeout(() => {
          expandTimer.current = null;
          setOpen(true);
        }, 600);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        stopExpand();
      }}
      onDrop={stopExpand}
      draggable={armed}
      onDragStart={(event) => {
        if (!armed) {
          event.preventDefault();
          return;
        }
        onDragStart(event);
      }}
      onDragEnd={(event) => {
        setArmed(false);
        onDragEnd(event);
      }}
    >
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5">
        <span
          role="button"
          tabIndex={-1}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (event.button === 0) setArmed(true);
          }}
          className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground select-none hover:bg-muted active:cursor-grabbing"
          title={t("automation.dragStep")}
          aria-label={t("automation.dragStep")}
        >
          <LuGripVertical />
        </span>
        <button
          type="button"
          className="flex w-[calc(100%-2.5rem)] min-w-0 cursor-pointer items-center gap-2 overflow-hidden text-left sm:w-auto sm:flex-1"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? (
            <LuChevronDown className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <LuChevronRight className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="w-5 shrink-0 text-xs text-muted-foreground tabular-nums">
            {number}
          </span>
          <span className="max-w-[55%] shrink-0 truncate text-sm font-medium">
            {step.label || t(`automation.actions.${step.type}.title`)}
          </span>
          {step.breakpoint === true && (
            <span
              role="img"
              className="size-2 shrink-0 rounded-full bg-destructive"
              aria-label={t("automation.breakpoint.marker")}
              title={t("automation.breakpoint.marker")}
            />
          )}
          {summary && (
            <span className="truncate font-mono text-xs text-muted-foreground">
              {summary}
            </span>
          )}
        </button>
        {runStep && (
          <Button
            variant="subtle"
            size="icon"
            className="size-7"
            disabled={running}
            onClick={async () => {
              setRunning(true);
              try {
                await runStep(step);
              } finally {
                setRunning(false);
              }
            }}
            title={t("automation.tools.runStep")}
            aria-label={t("automation.tools.runStep")}
          >
            {running ? <LuLoaderCircle className="animate-spin" /> : <LuPlay />}
          </Button>
        )}
        <Checkbox
          aria-label={t("automation.enabled")}
          checked={!disabled}
          onCheckedChange={(checked) => set("enabled", checked === true)}
        />
        <Button
          variant="subtle"
          size="icon"
          className="size-7"
          disabled={!onMoveUp}
          onClick={onMoveUp}
          aria-label={t("automation.moveUp")}
        >
          <LuArrowUp />
        </Button>
        <Button
          variant="subtle"
          size="icon"
          className="size-7"
          disabled={!onMoveDown}
          onClick={onMoveDown}
          aria-label={t("automation.moveDown")}
        >
          <LuArrowDown />
        </Button>
        <Button
          variant="subtle"
          size="icon"
          className="size-7"
          onClick={onDuplicate}
          aria-label={t("automation.duplicateStep")}
        >
          <LuCopy />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="subtle"
              size="icon"
              className="size-7"
              title={t("automation.moreStepActions")}
              aria-label={t("automation.moreStepActions")}
            >
              <LuEllipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onSelect={onCopy}>
              <LuCopy />
              {t("automation.copyStep")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!onPaste}
              onSelect={() => onPaste?.("above")}
            >
              <LuClipboardPaste />
              {t("automation.pasteAbove")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!onPaste}
              onSelect={() => onPaste?.("below")}
            >
              <LuClipboardPaste />
              {t("automation.pasteBelow")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {(["if", "loop", "try"] as const).map((kind) => (
              <DropdownMenuItem
                key={kind}
                disabled={!tree}
                onSelect={() => {
                  if (!tree) return;
                  tree.setRoot(
                    wrapStep(
                      tree.root,
                      step.id,
                      createStep(kind),
                      kind === "if" ? "then" : "steps",
                    ),
                  );
                }}
              >
                {t(`automation.wrap.${kind}`)}
              </DropdownMenuItem>
            ))}
            {spec.children && spec.children.length > 0 && (
              <DropdownMenuItem
                disabled={!tree}
                onSelect={() => tree?.setRoot(unwrapStep(tree.root, step.id))}
              >
                {t("automation.wrap.unwrap")}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {toggleSelect && (
              <DropdownMenuItem onSelect={() => toggleSelect(step.id)}>
                {selected?.has(step.id)
                  ? t("automation.bulk.unselect")
                  : t("automation.bulk.select")}
                <span className="ml-auto text-xs text-muted-foreground">
                  {t("automation.bulk.selectHint")}
                </span>
              </DropdownMenuItem>
            )}
            {runFrom && (
              <DropdownMenuItem onSelect={() => runFrom(step.id)}>
                <LuPlay />
                {t("automation.runFrom")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() =>
                set("breakpoint", step.breakpoint === true ? undefined : true)
              }
            >
              {step.breakpoint === true
                ? t("automation.breakpoint.remove")
                : t("automation.breakpoint.add")}
            </DropdownMenuItem>
            {spec.children && spec.children.length > 0 && (
              <>
                <DropdownMenuSeparator />
                {spec.children.map((child) => (
                  <DropdownMenuItem
                    key={child}
                    disabled={!tree?.clipboard}
                    onSelect={() => {
                      if (!tree?.clipboard) return;
                      const list = (step[child] as Step[] | undefined) ?? [];
                      set(child, [...list, cloneStep(tree.clipboard)]);
                      setOpen(true);
                    }}
                  >
                    <LuClipboardPaste />
                    {t("automation.pasteInto", {
                      branch: t(`automation.children.${child}`),
                    })}
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="subtle"
          size="icon"
          className="size-7"
          onClick={onDelete}
          aria-label={t("automation.deleteStep")}
        >
          <LuTrash2 />
        </Button>
      </div>
      {open && (
        <div className="grid grid-cols-1 gap-3 border-t px-3 py-3">
          <p className="text-xs text-muted-foreground">
            {t(`automation.actions.${step.type}.hint`)}
          </p>
          {step.type === "script" && (
            <p className="whitespace-pre-line text-xs text-muted-foreground">
              {t("automation.scriptObjectsHelp")}
            </p>
          )}
          {spec.fields.some((field) => field.key === "selector") && (
            <p className="text-xs text-muted-foreground">
              {t("automation.frameSelectorHelp")}
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {(step.type === "if" || step.type === "assert") && (
              <ConditionEditor
                idPrefix={step.id}
                condition={
                  step.condition ?? { kind: "element_exists", selector: "" }
                }
                onChange={(condition) => set("condition", condition)}
              />
            )}
            {basic.map((field) => (
              <FieldEditor
                key={field.key}
                idPrefix={step.id}
                field={field}
                value={step[field.key]}
                onChange={(value) => set(field.key, value)}
                onScenario={
                  field.key === "scenario_id" ? pickScenario : undefined
                }
                onPicked={field.key === "selector" ? applyPicked : undefined}
              />
            ))}
            {step.type === "loop" && (
              <div className="col-span-full grid gap-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`${step.id}-while`}
                    checked={!!step.condition}
                    onCheckedChange={(checked) =>
                      set(
                        "condition",
                        checked === true
                          ? { kind: "element_exists", selector: "" }
                          : undefined,
                      )
                    }
                  />
                  <Label
                    htmlFor={`${step.id}-while`}
                    className="cursor-pointer text-xs"
                  >
                    {t("automation.fields.loopWhile")}
                  </Label>
                </div>
                {step.condition && (
                  <ConditionEditor
                    idPrefix={`${step.id}-loop`}
                    condition={step.condition}
                    onChange={(condition) => set("condition", condition)}
                  />
                )}
              </div>
            )}
          </div>
          <div className="grid gap-2">
            <button
              type="button"
              className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced
                ? t("automation.lessOptions")
                : t("automation.moreOptions")}
            </button>
            {showAdvanced && (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label
                    htmlFor={`${step.id}-label`}
                    className="text-xs text-muted-foreground"
                  >
                    {t("automation.fields.label")}
                  </Label>
                  <Input
                    id={`${step.id}-label`}
                    className="h-8 text-xs"
                    value={step.label ?? ""}
                    onChange={(e) => set("label", e.target.value)}
                  />
                </div>
                <div className="flex items-center gap-2 self-end pb-2">
                  <Checkbox
                    id={`${step.id}-continue`}
                    checked={step.continue_on_error === true}
                    onCheckedChange={(checked) =>
                      set("continue_on_error", checked === true)
                    }
                  />
                  <Label
                    htmlFor={`${step.id}-continue`}
                    className="cursor-pointer text-xs"
                  >
                    {t("automation.fields.continueOnError")}
                  </Label>
                </div>
                <div className="grid gap-1">
                  <Label
                    htmlFor={`${step.id}-retries`}
                    className="text-xs text-muted-foreground"
                  >
                    {t("automation.fields.retries")}
                  </Label>
                  <Input
                    id={`${step.id}-retries`}
                    type="number"
                    min={0}
                    max={10}
                    className="h-8 text-xs"
                    value={step.retries ?? ""}
                    placeholder="0"
                    onChange={(e) =>
                      set(
                        "retries",
                        e.target.value === ""
                          ? undefined
                          : Math.max(0, Math.min(10, Number(e.target.value))),
                      )
                    }
                  />
                </div>
                {(step.retries ?? 0) > 0 && (
                  <div className="grid gap-1">
                    <Label
                      htmlFor={`${step.id}-retry-delay`}
                      className="text-xs text-muted-foreground"
                    >
                      {t("automation.fields.retryDelay")}
                    </Label>
                    <Input
                      id={`${step.id}-retry-delay`}
                      type="number"
                      min={0}
                      className="h-8 text-xs"
                      value={step.retry_delay_ms ?? ""}
                      placeholder="1000"
                      onChange={(e) =>
                        set(
                          "retry_delay_ms",
                          e.target.value === ""
                            ? undefined
                            : Math.max(0, Number(e.target.value)),
                        )
                      }
                    />
                  </div>
                )}
                <div className="grid gap-1">
                  <Label
                    htmlFor={`${step.id}-timeout`}
                    className="text-xs text-muted-foreground"
                  >
                    {t("automation.fields.stepTimeout")}
                  </Label>
                  <Input
                    id={`${step.id}-timeout`}
                    type="number"
                    min={0}
                    className="h-8 text-xs"
                    value={step.step_timeout_ms ?? ""}
                    placeholder="0"
                    onChange={(e) =>
                      set(
                        "step_timeout_ms",
                        e.target.value === "" || Number(e.target.value) <= 0
                          ? undefined
                          : Math.round(Number(e.target.value)),
                      )
                    }
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`${step.id}-breakpoint`}
                    checked={step.breakpoint === true}
                    onCheckedChange={(v) =>
                      set("breakpoint", v === true ? true : undefined)
                    }
                  />
                  <Label
                    htmlFor={`${step.id}-breakpoint`}
                    className="text-xs font-normal"
                  >
                    {t("automation.breakpoint.field")}
                  </Label>
                </div>
                {advanced.map((field) => (
                  <FieldEditor
                    key={field.key}
                    idPrefix={step.id}
                    field={field}
                    value={step[field.key]}
                    onChange={(value) => set(field.key, value)}
                    onScenario={
                      field.key === "scenario_id" ? pickScenario : undefined
                    }
                    onPicked={
                      field.key === "selector" ? applyPicked : undefined
                    }
                  />
                ))}
              </div>
            )}
          </div>
          {spec.children?.map((child) => (
            <div key={child} className="grid grid-cols-1 gap-2">
              <span className="text-xs font-semibold text-muted-foreground uppercase">
                {t(`automation.children.${child}`)}
              </span>
              <StepList
                depth={depth + 1}
                parentId={step.id}
                branch={child as StepBranch}
                steps={(step[child] as Step[] | undefined) ?? []}
                activeStepIds={activeStepIds}
                onChange={(children) => set(child, children)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
