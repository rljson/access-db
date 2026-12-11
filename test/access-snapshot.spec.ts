// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { can } from '@rljson/access-control';
import { Db } from '@rljson/db';
import { hsh } from '@rljson/hash';
import { IoMem } from '@rljson/io';
import type { Json } from '@rljson/json';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  accessTableCfgs,
  historyKey,
  readAccessSnapshot,
  refColumn,
  tableKeys,
} from '../src/index.ts';

import {
  companyUnits,
  createWorld,
  insertRows,
  insertUnits,
  setupContext,
} from './world.ts';

describe('readAccessSnapshot', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const tick = () => vi.setSystemTime(Date.now() + 1);

  it('builds the rights data, the organization and the user IDs', async () => {
    const { io } = await createWorld();
    const snapshot = await readAccessSnapshot(io);

    expect(snapshot.issues).toEqual([]);
    expect(snapshot.org.rootOf('north-1')).toBe('company');
    expect(snapshot.org.rootOf('other')).toBe('other');
    expect(snapshot.org.infoOf('north-1')).toEqual({ function: 'store' });
    expect(snapshot.org.unitsOf('ada')).toEqual(['north']);
    expect(snapshot.userIds.get(2)).toBe('bob');
    expect(snapshot.ref).toMatch(/^[\w-]{22}$/);

    const ctx = {
      data: snapshot.data,
      time: 0,
      online: true,
      org: snapshot.org,
    };
    const ada = { userId: 'ada', unitId: 'north', roleId: 'editor' };
    const doc = { type: 'document', id: 'd', ownerUnit: 'north-1' };
    expect(can(ada, 'document.write', doc, ctx).allowed).toBe(true);
  });

  it('keeps the flag of a sharing partner entry that only permits sharing', async () => {
    const { io, db } = await createWorld({ empty: true });
    await insertUnits(db, companyUnits);
    const entry = {
      id: 'sp',
      fromUnit: 'north',
      toUnit: 'south',
      objectType: 'document',
      access: 'read',
      mode: 'link',
    };
    await insertRows(db, 'sharingPartners', [entry]);
    const standing = await readAccessSnapshot(io);
    expect(standing.org.unitRelease('north', 'south', 'document')).toEqual({
      mode: 'link',
      access: 'read',
    });

    await insertRows(db, 'sharingPartners', [{ ...entry, standing: false }]);
    const permitted = await readAccessSnapshot(io);
    expect(permitted.org.unitRelease('north', 'south', 'document')).toBe(
      undefined,
    );
  });

  it('reads missing tables as empty', async () => {
    const io = new IoMem();
    await io.init();
    const snapshot = await readAccessSnapshot(io);
    expect(snapshot.org.roots()).toEqual([]);
    expect(snapshot.userIds.size).toBe(0);
    expect(snapshot.issues).toEqual([]);
  });

  it('reads tables with other keys', async () => {
    const keys = tableKeys({ roles: 'myRoles', units: 'myUnits' });
    const io = new IoMem();
    await io.init();
    const db = new Db(io, { context: setupContext });
    for (const cfg of accessTableCfgs(keys)) {
      await db.core.createTableWithInsertHistory(cfg);
    }
    await insertUnits(db, companyUnits, keys);
    await insertRows(db, 'myRoles', [{ id: 'r', rights: [] }]);

    const snapshot = await readAccessSnapshot(io, keys);
    expect(snapshot.org.hasUnit('south')).toBe(true);
  });

  describe('lets the newest row of an ID count', () => {
    it('by the insert history', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { io, db } = await createWorld({ empty: true });
      const row = {
        id: 'm',
        userId: 'ada',
        containerType: 'unit',
        containerId: 'north',
      };
      await insertUnits(db, companyUnits);
      await insertRows(db, 'memberships', [row]);
      tick();
      await insertRows(db, 'memberships', [{ ...row, revoked: true }]);
      expect((await readAccessSnapshot(io)).org.unitsOf('ada')).toEqual([]);

      // The same row again: its hash exists, its newest insert counts
      tick();
      await insertRows(db, 'memberships', [row]);
      expect((await readAccessSnapshot(io)).org.unitsOf('ada')).toEqual([
        'north',
      ]);
    });

    it('and puts rows without insert history first, by hash', async () => {
      const { io, db } = await createWorld({ empty: true });
      await insertUnits(db, companyUnits);
      const row = {
        id: 'm',
        userId: 'ada',
        containerType: 'unit',
        containerId: 'north',
      };

      // Written past the Db: no insert history
      await io.write({
        data: {
          memberships: {
            _type: 'components',
            _data: [row, { ...row, containerId: 'south' }],
          },
        },
      } as never);
      const before = (await readAccessSnapshot(io)).org.unitsOf('ada');
      expect(before).toHaveLength(1);

      await insertRows(db, 'memberships', [{ ...row, revoked: true }]);
      expect((await readAccessSnapshot(io)).org.unitsOf('ada')).toEqual([]);
    });

    it('and reads a time ID without a time as time 0', async () => {
      const { io, db } = await createWorld({ empty: true });
      await insertUnits(db, companyUnits);
      const active = hsh<Json>({
        id: 'm',
        userId: 'ada',
        containerType: 'unit',
        containerId: 'north',
      });
      const revoked = hsh<Json>({ ...active, _hash: '', revoked: true });
      await io.write({
        data: {
          memberships: { _type: 'components', _data: [active, revoked] },
          membershipsInsertHistory: {
            _type: 'insertHistory',
            _data: [
              { timeId: 'no-time', route: '/m', membershipsRef: revoked._hash },
              { timeId: '5:abcd', route: '/m', membershipsRef: active._hash },
            ],
          },
        },
      } as never);
      const snapshot = await readAccessSnapshot(io);
      expect(snapshot.org.unitsOf('ada')).toEqual(['north']);
    });
  });

  describe('reads the Unit Tree', () => {
    it('from the newest Root Unit node of every Tenant', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { io, db } = await createWorld({ empty: true });
      await insertUnits(db, companyUnits);
      tick();
      await insertUnits(db, [
        ...companyUnits,
        { id: 'west', parent: 'company' },
      ]);

      const snapshot = await readAccessSnapshot(io);
      expect(snapshot.org.hasUnit('west')).toBe(true);
      expect(snapshot.org.roots()).toEqual(['company']);
    });

    it('and reports a missing Root Unit node', async () => {
      const { io } = await createWorld({ empty: true });
      await io.write({
        data: {
          unitsInsertHistory: {
            _type: 'insertHistory',
            _data: [{ timeId: '1:abcd', route: '/units', unitsRef: 'gone' }],
          },
        },
      } as never);
      const snapshot = await readAccessSnapshot(io);
      expect(snapshot.issues).toHaveLength(1);
      expect(snapshot.issues[0]).toContain('gone');
    });
  });

  it('gives another ref when the rows change', async () => {
    const { io, db } = await createWorld();
    const before = (await readAccessSnapshot(io)).ref;
    expect((await readAccessSnapshot(io)).ref).toBe(before);
    await insertRows(db, 'roles', [{ id: 'new', rights: [] }]);
    expect((await readAccessSnapshot(io)).ref).not.toBe(before);
  });
});

describe('historyKey', () => {
  it('names the insert history table of a table', () => {
    expect(historyKey('roles')).toBe('rolesInsertHistory');
  });
});

describe('refColumn', () => {
  it('names the ref column with a lower first letter', () => {
    expect(refColumn('roles')).toBe('rolesRef');
    expect(refColumn('Roles')).toBe('rolesRef');
  });
});

describe('readAccessSnapshot on an Io without table hashes', () => {
  it('reads the rows all the same', async () => {
    const { io } = await createWorld();
    const plain = Object.create(io) as IoMem;
    plain.dumpTable = async (request) => {
      const dump = await io.dumpTable(request);
      const table = dump[request.table] as unknown as { _hash?: string };
      delete table._hash;
      return dump;
    };
    const snapshot = await readAccessSnapshot(plain);
    expect(snapshot.userIds.size).toBe(4);
  });
});
