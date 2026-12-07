// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { hsh } from '@rljson/hash';
import type { UnitRow } from '@rljson/org';
import type { Tree } from '@rljson/rljson';

// .............................................................................
/**
 * Builds the nodes of the Unit Tree of one Tenant from flat Units, for
 * `Db.insertTrees()`. The node ID is the Unit ID; the Root Unit node comes
 * last. `unitRowsFromTree()` of `@rljson/org` reads them back.
 * @param units - The Units of one Tenant, the Root Unit first
 * @param infoRefs - The hash of the info row of a Unit, by Unit ID
 * @returns The nodes, children before their parents
 */
export const unitTreeNodes = (
  units: readonly UnitRow[],
  infoRefs: Readonly<Record<string, string>> = {},
): Tree[] => {
  const nodes: Tree[] = [];
  const build = (id: string): string => {
    const children = units
      .filter((u) => u.parent === id)
      .map((u) => build(u.id));
    const ref = infoRefs[id];
    const node = hsh<Tree>({
      id,
      isParent: true,
      meta: ref ? { unitInfoRef: ref } : null,
      children: children.length ? children : null,
    });
    nodes.push(node);
    return node._hash as string;
  };
  build(units[0].id);
  return nodes;
};
