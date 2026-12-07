// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

// Measures the cost the access check adds to reads and writes of a Db: in a
// Tenant of 2,211 Units with 20,000 users, a table of 20,000 objects and a
// bulk write of 30,000 parts of one object. Fails if a read grows beyond a
// generous budget; the measured values are attached to the test as
// annotations.

import { performance } from 'node:perf_hooks';

import { DbEvents } from '@rljson/db';
import { hsh } from '@rljson/hash';
import { type Io, IoMem } from '@rljson/io';
import type { Json } from '@rljson/json';
import type { UnitRow } from '@rljson/org';
import {
  createInsertHistoryTableCfg,
  type Rljson,
  type TableCfg,
} from '@rljson/rljson';
import { describe, expect, it } from 'vitest';

import {
  AccessDb,
  accessTableCfgs,
  type ProtectedTable,
  unitTreeNodes,
} from '../src/index.ts';

// .............................................................................
const regions = 10;
const districtsPerRegion = 10;
const storesPerDistrict = 20;
const usersPerStore = 10;
const objectsPerStore = 10;
const roleCount = 20;
const rightsPerRole = 30;
const shareCount = 10_000;
const bulkParts = 30_000;
const singleReads = 1_000;

// The budgets, far above the measured values, so slow CI passes
const budgetPerReadUs = 2_000;
const budgetPerRowUs = 20;

// .............................................................................
const units: UnitRow[] = [{ id: 'g' }];
const stores: string[] = [];
for (let r = 0; r < regions; r++) {
  const region = `g-r${r}`;
  units.push({ id: region, parent: 'g' });
  for (let d = 0; d < districtsPerRegion; d++) {
    const district = `${region}-d${d}`;
    units.push({ id: district, parent: region });
    for (let s = 0; s < storesPerDistrict; s++) {
      const store = `${district}-s${s}`;
      units.push({ id: store, parent: district });
      stores.push(store);
    }
  }
}

const userId = (store: number, i: number) => `u-${store}-${i}`;
const users: Json[] = [];
const memberships: Json[] = [];
const roleAssignments: Json[] = [];
stores.forEach((store, s) => {
  for (let i = 0; i < usersPerStore; i++) {
    const id = userId(s, i);
    users.push({ id, shortId: users.length + 1 });
    memberships.push({
      id: `m-${id}`,
      userId: id,
      containerType: 'unit',
      containerId: store,
    });
    roleAssignments.push({
      id: `ra-${id}`,
      principalType: 'user',
      principalId: id,
      roleId: 'role-0',
      scopeUnit: store,
    });
  }
});

// A region manager: one more user, a member of the region
users.push({ id: 'manager', shortId: users.length + 1 });
memberships.push({
  id: 'm-manager',
  userId: 'manager',
  containerType: 'unit',
  containerId: 'g-r3',
});
roleAssignments.push({
  id: 'ra-manager',
  principalType: 'user',
  principalId: 'manager',
  roleId: 'role-0',
  scopeUnit: 'g-r3',
});

const roles: Json[] = Array.from({ length: roleCount }, (_, r) => ({
  id: `role-${r}`,
  rights: [
    { right: 'object.read' },
    { right: 'object.write' },
    ...Array.from({ length: rightsPerRole - 2 }, (_, i) => ({
      right: `type${i}.read`,
    })),
  ],
}));

const objects: Json[] = [];
stores.forEach((store, s) => {
  for (let i = 0; i < objectsPerStore; i++) {
    objects.push({ id: `o-${s}-${i}`, unit: store, title: `Object ${i}` });
  }
});

const shares: Json[] = Array.from({ length: shareCount }, (_, i) => ({
  id: `s-${i}`,
  objectType: 'object',
  objectId: `o-${(i * 7) % stores.length}-0`,
  principalType: 'user',
  principalId: userId((i * 13) % stores.length, 0),
  access: 'read',
  mode: 'link',
}));

const table = (rows: Json[], type = 'components') => ({
  _type: type,
  _data: rows,
});

// .............................................................................
const tables: Record<string, ProtectedTable> = {
  objects: { objectType: 'object', ownerUnitOf: (r) => r.unit as string },
  few: { objectType: 'object', ownerUnitOf: (r) => r.unit as string },
  parts: {
    objectType: 'object',
    objectIdOf: (r) => r.objectId as string,
    ownerUnitOf: (r) => r.unit as string,
  },
};
tables.parts2 = tables.parts;

const cfg = (key: string, columns: string[]): TableCfg => ({
  key,
  type: 'components',
  columns: ['_hash', ...columns].map((c) => ({
    key: c,
    type: 'string',
    titleLong: c,
    titleShort: c,
  })),
  isHead: false,
  isRoot: false,
  isShared: true,
});

const setup = async () => {
  const io = new IoMem();
  await io.init();
  await io.isReady();
  const tableCfgs = [
    ...accessTableCfgs(),
    cfg('objects', ['id', 'unit', 'title']),
    cfg('few', ['id', 'unit', 'title']),
    cfg('parts', ['objectId', 'unit', 'text']),
    cfg('parts2', ['objectId', 'unit', 'text']),
  ];
  for (const tableCfg of tableCfgs) {
    await io.createOrExtendTable({ tableCfg });
    if (tableCfg.key === 'units') {
      await io.createOrExtendTable({
        tableCfg: createInsertHistoryTableCfg(tableCfg),
      });
    }
  }
  const nodes = unitTreeNodes(units);
  await io.write({
    data: {
      units: table(unitTreeNodes(units), 'trees'),
      unitsInsertHistory: table(
        [
          {
            timeId: '1:abcd',
            route: '/units',
            unitsRef: nodes[nodes.length - 1]._hash as string,
          },
        ],
        'insertHistory',
      ),
      users: table(users),
      memberships: table(memberships),
      roles: table(roles),
      roleAssignments: table(roleAssignments),
      shares: table(shares),
      objects: table(objects),
      few: table(objects.slice(12340, 12350)),
    } as unknown as Rljson,
  });
  return io;
};

// .............................................................................
/** Runs a function n times, returns the time per run in µs */
const measure = async (n: number, fn: () => Promise<unknown>) => {
  const start = performance.now();
  for (let i = 0; i < n; i++) await fn();
  return ((performance.now() - start) * 1000) / n;
};

const rowsOf = (data: Rljson, key: string) =>
  (data[key] as unknown as { _data: Json[] })._data;

describe('AccessDb, cost of a read', () => {
  it('stays within the budget in a large Tenant and a bulk write', async ({
    annotate,
  }) => {
    const io: Io = await setup();
    const events = new DbEvents();
    const plain = io;

    // Without the access check
    const all = { table: 'objects', where: {} };
    const one = { table: 'few', where: { id: 'o-1234-5' } };
    await plain.readRows(all);
    const allPlainUs = await measure(20, () => plain.readRows(all));
    const onePlainUs = await measure(singleReads, () => plain.readRows(one));

    // With a hook that keeps every row: the cost of the event model
    const removeNoop = events.beforeRead(() => ({ filter: () => true }));
    const noop = events.io(io, {});
    const allNoopUs = await measure(20, () => noop.readRows(all));
    const oneNoopUs = await measure(singleReads, () => noop.readRows(one));
    removeNoop();

    // With the access check
    const access = new AccessDb({ events, io, tables });
    const snapshotStart = performance.now();
    const snapshot = await access.snapshot();
    const snapshotMs = performance.now() - snapshotStart;
    expect(snapshot.issues).toEqual([]);

    const store = 1234;
    const clerk = events.io(io, {
      user: store * usersPerStore + 1,
      unit: stores[store],
      role: 'role-0',
    });
    const manager = events.io(io, {
      userId: 'manager',
      unit: 'g-r3',
      role: 'role-0',
    });

    const clerkRows = rowsOf(await clerk.readRows(all), 'objects').length;
    const managerRows = rowsOf(await manager.readRows(all), 'objects').length;
    expect(clerkRows).toBeGreaterThanOrEqual(objectsPerStore);
    expect(managerRows).toBe(objects.length / regions);
    expect(rowsOf(await clerk.readRows(one), 'few')).toHaveLength(1);

    const allClerkUs = await measure(20, () => clerk.readRows(all));
    const allManagerUs = await measure(20, () => manager.readRows(all));
    const oneClerkUs = await measure(singleReads, () => clerk.readRows(one));

    // A bulk write of parts of one object: checked once at the object
    const parts = (key: string) =>
      ({
        [key]: table(
          Array.from({ length: bulkParts }, (_, i) =>
            hsh<Json>({
              objectId: `o-${store}-0`,
              unit: stores[store],
              text: `${i}`,
            }),
          ),
        ),
      }) as unknown as Rljson;
    const plainParts = parts('parts');
    const checkedParts = parts('parts2');
    let start = performance.now();
    await plain.write({ data: plainParts });
    const bulkPlainMs = performance.now() - start;
    access.refresh();
    await access.snapshot();
    start = performance.now();
    await clerk.write({ data: checkedParts });
    const bulkWriteMs = performance.now() - start;

    const perRowUs = (allClerkUs - allPlainUs) / objects.length;
    const perReadUs = oneClerkUs - onePlainUs;

    await annotate(
      `${units.length} Units, ${users.length} users, ` +
        `${roleAssignments.length} assignments, ${shares.length} releases, ` +
        `${objects.length} objects; snapshot ${snapshotMs.toFixed(0)} ms; ` +
        `read of one row of a small table ${onePlainUs.toFixed(0)} µs plain, ` +
        `${oneNoopUs.toFixed(0)} µs with a hook keeping all, ` +
        `${oneClerkUs.toFixed(0)} µs checked (+${perReadUs.toFixed(0)} µs); ` +
        `read of ${objects.length} rows ${(allPlainUs / 1000).toFixed(1)} ms ` +
        `plain, ${(allNoopUs / 1000).toFixed(1)} ms with a hook keeping all, ` +
        `${(allClerkUs / 1000).toFixed(1)} ms checked for a store ` +
        `(${clerkRows} kept), ${(allManagerUs / 1000).toFixed(1)} ms for a ` +
        `region (${managerRows} kept), +${perRowUs.toFixed(2)} µs per row; ` +
        `bulk write of ${bulkParts} parts ${bulkPlainMs.toFixed(0)} ms plain, ` +
        `${bulkWriteMs.toFixed(0)} ms checked`,
    );

    expect(perReadUs).toBeLessThan(budgetPerReadUs);
    expect(perRowUs).toBeLessThan(budgetPerRowUs);
  }, 120_000);
});
