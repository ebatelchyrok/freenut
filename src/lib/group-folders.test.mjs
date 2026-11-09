import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allFolderPaths,
  buildFolderTree,
  containsSelection,
  flattenFolders,
  folderSelectionId,
  groupIdForSelection,
  groupIdsForSelection,
  joinPath,
  leafName,
  parentPath,
  selectionIdForNode,
  selectionLabel,
} from "./group-folders.ts";

const groups = [
  { id: "g1", name: "Shops/US", count: 2 },
  { id: "g2", name: "Farm", count: 3 },
  { id: "g3", name: "Shops/DE", count: 1 },
  { id: "g4", name: "Shops", count: 4 },
  { id: "g5", name: "Shops/US/Amazon", count: 5 },
];

test("builds a sorted tree with virtual and real folders", () => {
  const tree = buildFolderTree(groups);
  assert.deepEqual(
    tree.map((n) => n.name),
    ["Farm", "Shops"],
  );
  const shops = tree[1];
  assert.equal(shops.group?.id, "g4");
  assert.equal(shops.ownCount, 4);
  assert.equal(shops.totalCount, 12);
  assert.deepEqual(
    shops.children.map((n) => n.name),
    ["DE", "US"],
  );
  const us = shops.children[1];
  assert.equal(us.totalCount, 7);
  assert.equal(us.children[0].path, "Shops/US/Amazon");
  assert.equal(us.children[0].depth, 2);
});

test("virtual parents exist without a group", () => {
  const tree = buildFolderTree([{ id: "a", name: "A/B/C", count: 1 }]);
  assert.equal(tree[0].group, null);
  assert.equal(tree[0].children[0].group, null);
  assert.equal(tree[0].children[0].children[0].group?.id, "a");
  assert.equal(tree[0].totalCount, 1);
  assert.equal(selectionIdForNode(tree[0]), folderSelectionId("A"));
  assert.equal(selectionIdForNode(tree[0].children[0].children[0]), "a");
});

test("a folder selection covers every group below it", () => {
  assert.equal(groupIdsForSelection("__all__", groups), null);
  assert.deepEqual([...groupIdsForSelection("g2", groups)], ["g2"]);
  assert.deepEqual(
    [...groupIdsForSelection(folderSelectionId("Shops"), groups)].sort(),
    ["g1", "g3", "g4", "g5"],
  );
  assert.deepEqual(
    [...groupIdsForSelection(folderSelectionId("Shops/US"), groups)].sort(),
    ["g1", "g5"],
  );
  // "Shop" is not a prefix folder of "Shops".
  assert.equal(groupIdsForSelection(folderSelectionId("Shop"), groups).size, 0);
});

test("the real group of a selection", () => {
  assert.equal(groupIdForSelection(folderSelectionId("Shops"), groups), "g4");
  assert.equal(groupIdForSelection(folderSelectionId("Nope"), groups), null);
  assert.equal(groupIdForSelection("g2", groups), "g2");
  assert.equal(groupIdForSelection("__all__", groups), null);
});

test("paths, labels and flattening", () => {
  assert.equal(parentPath(" Shops / US "), "Shops");
  assert.equal(leafName("Shops/US"), "US");
  assert.equal(joinPath("Shops", "/DE/"), "Shops/DE");
  assert.equal(joinPath("", "Farm"), "Farm");
  assert.deepEqual(allFolderPaths(["Shops/US/Amazon", "Farm"]), [
    "Farm",
    "Shops",
    "Shops/US",
    "Shops/US/Amazon",
  ]);
  assert.equal(
    selectionLabel(folderSelectionId("Shops/US"), groups),
    "Shops › US",
  );
  assert.equal(selectionLabel("g5", groups), "Shops › US › Amazon");
  const flat = flattenFolders(buildFolderTree(groups)).map((n) => n.path);
  assert.deepEqual(flat, [
    "Farm",
    "Shops",
    "Shops/DE",
    "Shops/US",
    "Shops/US/Amazon",
  ]);
  const shops = buildFolderTree(groups)[1];
  assert.equal(containsSelection(shops, "g5"), true);
  assert.equal(containsSelection(shops, "g2"), false);
});
