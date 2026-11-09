/**
 * Folders and subfolders on top of flat groups: a group named "Shops/US" is
 * the subfolder "US" of the folder "Shops". A folder that has no group of its
 * own ("Shops" when only "Shops/US" and "Shops/DE" exist) is virtual: it can
 * be selected, and then shows the profiles of everything inside it.
 */

export interface FolderGroup {
  id: string;
  name: string;
  count?: number;
}

export interface FolderNode {
  /** Full path, segments joined by "/" ("Shops/US"). */
  path: string;
  /** Last segment ("US"). */
  name: string;
  depth: number;
  /** The group whose name is exactly this path, if there is one. */
  group: FolderGroup | null;
  children: FolderNode[];
  /** Profiles directly in this folder's own group. */
  ownCount: number;
  /** Profiles in this folder and every subfolder. */
  totalCount: number;
}

export const FOLDER_PREFIX = "folder:";
export const ALL_GROUPS_ID = "__all__";

export function splitPath(name: string): string[] {
  return name
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function normalizePath(name: string): string {
  return splitPath(name).join("/");
}

export function parentPath(name: string): string {
  const parts = splitPath(name);
  return parts.slice(0, -1).join("/");
}

export function leafName(name: string): string {
  const parts = splitPath(name);
  return parts[parts.length - 1] ?? name.trim();
}

export function joinPath(parent: string, leaf: string): string {
  return [...splitPath(parent), ...splitPath(leaf)].join("/");
}

export function isFolderSelection(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith(FOLDER_PREFIX));
}

export function folderSelectionId(path: string): string {
  return `${FOLDER_PREFIX}${normalizePath(path)}`;
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** The folder tree of the groups, sorted by name at every level. */
export function buildFolderTree(groups: readonly FolderGroup[]): FolderNode[] {
  const root: FolderNode = {
    path: "",
    name: "",
    depth: -1,
    group: null,
    children: [],
    ownCount: 0,
    totalCount: 0,
  };
  const byPath = new Map<string, FolderNode>([["", root]]);
  const nodeFor = (parts: string[]): FolderNode => {
    const path = parts.join("/");
    const existing = byPath.get(path);
    if (existing) return existing;
    const parent = nodeFor(parts.slice(0, -1));
    const node: FolderNode = {
      path,
      name: parts[parts.length - 1] ?? "",
      depth: parts.length - 1,
      group: null,
      children: [],
      ownCount: 0,
      totalCount: 0,
    };
    parent.children.push(node);
    byPath.set(path, node);
    return node;
  };
  for (const group of groups) {
    const parts = splitPath(group.name);
    if (parts.length === 0) continue;
    const node = nodeFor(parts);
    // Two groups can normalize to one path ("A/B" and "A / B"): the first
    // keeps the node, the other still counts.
    if (!node.group) node.group = group;
    node.ownCount += group.count ?? 0;
  }
  const finish = (node: FolderNode): number => {
    node.children.sort((a, b) => compareNames(a.name, b.name));
    node.totalCount =
      node.ownCount + node.children.reduce((sum, c) => sum + finish(c), 0);
    return node.totalCount;
  };
  finish(root);
  return root.children;
}

/** Every node, parents before children, for indented menus. */
export function flattenFolders(nodes: readonly FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: readonly FolderNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function hasSubfolders(groups: readonly FolderGroup[]): boolean {
  return groups.some((group) => splitPath(group.name).length > 1);
}

/**
 * The selection id a node stands for in the strip: a folder with subfolders
 * selects everything inside it, a leaf selects its own group.
 */
export function selectionIdForNode(node: FolderNode): string {
  if (node.children.length === 0 && node.group) return node.group.id;
  return folderSelectionId(node.path);
}

/**
 * The group ids a selection covers; null means "all profiles".
 * A folder covers its own group and every group below it.
 */
export function groupIdsForSelection(
  selection: string | null | undefined,
  groups: readonly FolderGroup[],
): Set<string> | null {
  if (!selection || selection === ALL_GROUPS_ID) return null;
  if (!isFolderSelection(selection)) return new Set([selection]);
  const path = normalizePath(selection.slice(FOLDER_PREFIX.length));
  const ids = new Set<string>();
  for (const group of groups) {
    const name = normalizePath(group.name);
    if (name === path || name.startsWith(`${path}/`)) ids.add(group.id);
  }
  return ids;
}

/** The real group a selection points at, for "new profile goes here". */
export function groupIdForSelection(
  selection: string | null | undefined,
  groups: readonly FolderGroup[],
): string | null {
  if (!selection || selection === ALL_GROUPS_ID) return null;
  if (!isFolderSelection(selection)) return selection;
  const path = normalizePath(selection.slice(FOLDER_PREFIX.length));
  return groups.find((group) => normalizePath(group.name) === path)?.id ?? null;
}

/** Whether a node or any node below it is the current selection. */
export function containsSelection(
  node: FolderNode,
  selection: string | null | undefined,
): boolean {
  if (!selection) return false;
  if (selection === folderSelectionId(node.path)) return true;
  if (node.group?.id === selection) return true;
  return node.children.some((child) => containsSelection(child, selection));
}

/** Every folder path that exists, including virtual parents, sorted. */
export function allFolderPaths(names: readonly string[]): string[] {
  const paths = new Set<string>();
  for (const name of names) {
    const parts = splitPath(name);
    for (let i = 1; i <= parts.length; i++) {
      paths.add(parts.slice(0, i).join("/"));
    }
  }
  return [...paths].sort(compareNames);
}

/** A readable label for a selection: "Shops › US". */
export function selectionLabel(
  selection: string | null | undefined,
  groups: readonly FolderGroup[],
): string | null {
  if (!selection || selection === ALL_GROUPS_ID) return null;
  const path = isFolderSelection(selection)
    ? selection.slice(FOLDER_PREFIX.length)
    : groups.find((group) => group.id === selection)?.name;
  return path ? splitPath(path).join(" › ") : null;
}
