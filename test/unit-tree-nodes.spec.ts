// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { unitRowsFromTree } from '@rljson/org';
import { describe, expect, it } from 'vitest';

import { unitTreeNodes } from '../src/index.ts';

describe('unitTreeNodes', () => {
  const units = [
    { id: 'company' },
    { id: 'north', parent: 'company' },
    { id: 'north-1', parent: 'north' },
    { id: 'south', parent: 'company' },
  ];

  it('builds nodes that unitRowsFromTree reads back', () => {
    const nodes = unitTreeNodes(units);
    const root = nodes[nodes.length - 1];
    expect(root.id).toBe('company');
    expect(nodes.find((n) => n.id === 'south')!.children).toBeNull();

    const { units: read, issues } = unitRowsFromTree({
      nodes: nodes as never,
      rootHash: root._hash as string,
    });
    expect(issues).toEqual([]);
    expect(read).toEqual(expect.arrayContaining(units));
    expect(read).toHaveLength(units.length);
  });

  it('points to the info rows of the Units', () => {
    const nodes = unitTreeNodes(units, { north: 'info-hash' });
    expect(nodes.find((n) => n.id === 'north')!.meta).toMatchObject({
      unitInfoRef: 'info-hash',
    });
    expect(nodes.find((n) => n.id === 'south')!.meta).toBeNull();
  });
});
