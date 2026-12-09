// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import type { AccessRequest } from '@rljson/access-control';
import { Db, DbHookRefusedError } from '@rljson/db';
import type { Io } from '@rljson/io';
import type { Json } from '@rljson/json';
import { type Rljson, Route } from '@rljson/rljson';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  AccessDb,
  type AccessDbOptions,
  accessTableKeys,
  historyKey,
} from '../src/index.ts';

import {
  contexts,
  createWorld,
  documentsCfg,
  insertRows,
  isSetup,
} from './world.ts';

describe('AccessDb', () => {
  let io: Io;
  let db: Db;
  let access: AccessDb;

  const attach = (options: Partial<AccessDbOptions> = {}) =>
    new AccessDb({
      events: db.events,
      io,
      tables: {
        documents: {
          objectType: 'document',
          ownerUnitOf: (r) => r.unit as string,
        },
        lines: {
          objectType: 'document',
          objectIdOf: (r) => r.documentId as string,
          ownerUnitOf: (r) => r.unit as string,
        },
      },
      isTrusted: isSetup,
      ...options,
    });

  beforeEach(async () => {
    ({ io, db } = await createWorld());
    access = attach();
  });

  const ids = (data: Rljson, table = 'documents'): string[] =>
    ((data[table] as unknown as { _data: Json[] })._data ?? [])
      .map((r) => (r.id ?? r.documentId) as string)
      .sort();

  const readDocuments = async (context: object) =>
    ids(
      await db
        .ioFor(context as never)
        .readRows({ table: 'documents', where: {} }),
    );

  const dbOf = (context: object) =>
    new Db(io, { events: db.events, context: context as never });

  const line = (documentId: string, unit: string, text: string) => ({
    documentId,
    unit,
    text,
  });

  describe('reads', () => {
    it('keep only the objects the subject may read', async () => {
      expect(await readDocuments(contexts.ada)).toEqual([
        'd-north',
        'd-north-1',
        'd-south-shared',
      ]);
      expect(await readDocuments(contexts.bob)).toEqual([
        'd-south',
        'd-south-shared',
      ]);
      expect(await readDocuments(contexts.cy)).toEqual(['d-other']);
      expect(await readDocuments(contexts.dan)).toEqual([
        'd-north',
        'd-north-1',
        'd-south',
        'd-south-shared',
      ]);
    });

    it('filter the protected tables of a dump', async () => {
      const dump = await db.ioFor(contexts.bob as never).dump();
      expect(ids(dump)).toEqual(['d-south', 'd-south-shared']);
      expect(ids(dump, 'roles')).toEqual(['editor', 'reader']);
    });

    it('pass the tables nobody protects unchecked', async () => {
      await insertRows(db, 'notes', [line('d-north', 'north', 'a note')]);
      const data = await db.ioFor({}).readRows({ table: 'notes', where: {} });
      expect(ids(data, 'notes')).toEqual(['d-north']);
    });

    it('are refused without a subject', async () => {
      await expect(readDocuments({})).rejects.toThrow(
        'Hook "access" refused readRows on documents: the context names no user',
      );
      await expect(
        readDocuments({ user: 1, unit: 'south', role: 'editor' }),
      ).rejects.toThrow('user ada is no member of Unit south');
    });

    it('pass unchecked for a trusted context', async () => {
      expect(await readDocuments({ service: 'setup' })).toHaveLength(5);
    });

    it('go through Db.get', async () => {
      const { rljson } = await dbOf(contexts.cy).get(
        Route.fromFlat('/documents'),
        {},
      );
      expect(ids(rljson)).toEqual(['d-other']);
    });
  });

  describe('writes', () => {
    it('pass when the subject may write every object', async () => {
      await insertRows(dbOf(contexts.ada), 'documents', [
        { id: 'd-north-2', title: 'New', unit: 'north-1' },
      ]);
      expect(await readDocuments(contexts.ada)).toContain('d-north-2');
    });

    it('are refused with the reason of can()', async () => {
      const error = await insertRows(dbOf(contexts.ada), 'documents', [
        { id: 'd-south', title: 'Changed', unit: 'south' },
      ]).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(DbHookRefusedError);
      expect((error as DbHookRefusedError).reason).toBe(
        'document d-south: role editor holds document.write, but no Scope ' +
          'contains the Owner Unit south, and no release names the subject',
      );
      expect(await readDocuments(contexts.bob)).toEqual([
        'd-south',
        'd-south-shared',
      ]);
    });

    it('are refused when a read release is all the subject has', async () => {
      await expect(
        insertRows(dbOf(contexts.ada), 'documents', [
          { id: 'd-south-shared', title: 'Changed', unit: 'south' },
        ]),
      ).rejects.toThrow('document d-south-shared:');
    });

    it('are refused without a subject', async () => {
      await expect(
        db.ioFor({ user: 2 } as never).write({
          data: {
            documents: { _type: 'components', _data: [{ id: 'x' }] },
          } as never,
        }),
      ).rejects.toThrow('the context names no Unit');
    });

    it('pass the tables nobody protects and new tables unchecked', async () => {
      const ada = dbOf(contexts.ada);
      await insertRows(ada, 'notes', [line('d-south', 'south', 'a note')]);
      await ada.core.createTableWithInsertHistory({
        ...documentsCfg,
        key: 'documents2',
      });
      await db
        .ioFor(contexts.ada as never)
        .createOrExtendTable({ tableCfg: documentsCfg });

      const notes = await db.ioFor({}).readRows({ table: 'notes', where: {} });
      expect(ids(notes, 'notes')).toEqual(['d-south']);
      expect(await io.tableExists('documents2')).toBe(true);
    });

    it('pass unchecked for a trusted context', async () => {
      await insertRows(db, 'documents', [
        { id: 'd-x', title: 'X', unit: 'nowhere' },
      ]);
      expect(await readDocuments({ service: 'setup' })).toContain('d-x');
    });

    it('are refused when they move an object to another Owner Unit', async () => {
      await expect(
        insertRows(dbOf(contexts.ada), 'documents', [
          { id: 'd-south', title: 'Taken', unit: 'north' },
        ]),
      ).rejects.toThrow(
        'document d-south: the Owner Unit south of the object never ' +
          'changes, not to north',
      );
      expect(await readDocuments(contexts.ada)).not.toContain('d-south');
    });

    it('pass a new version in the same Owner Unit', async () => {
      await insertRows(dbOf(contexts.ada), 'documents', [
        { id: 'd-north', title: 'New title', unit: 'north' },
      ]);
      const data = await db
        .ioFor(contexts.ada as never)
        .readRows({ table: 'documents', where: { id: 'd-north' } });
      expect(ids(data)).toEqual(['d-north', 'd-north']);
    });

    it('check many objects against the whole stored table', async () => {
      const many = Array.from({ length: 20 }, (_, i) => ({
        id: `d-many-${i}`,
        title: `Many ${i}`,
        unit: 'north',
      }));
      const ada = db.ioFor(contexts.ada as never);
      const write = (rows: object[]) =>
        ada.write({
          data: { documents: { _type: 'components', _data: rows } } as never,
        });

      await expect(
        write([...many, { id: 'd-south', title: 'Taken', unit: 'north' }]),
      ).rejects.toThrow('document d-south: the Owner Unit south');

      await write(many);
      expect(await readDocuments(contexts.ada)).toContain('d-many-19');
    });

    it('compare the Owner Unit of the options for rows naming none', async () => {
      access.detach();
      access = attach({
        tables: {
          documents: {
            objectType: 'document',
            ownerUnitOf: (r) => r.unit as string | undefined,
          },
        },
        ownerUnit: 'north',
      });
      await insertRows(dbOf(contexts.ada), 'documents', [
        { id: 'd-north', title: 'Unit from the options' },
      ]);
      await expect(
        insertRows(dbOf(contexts.ada), 'documents', [
          { id: 'd-north-1', title: 'Moved up' },
        ]),
      ).rejects.toThrow('the Owner Unit north-1 of the object never changes');
    });

    it('do not look up rows without an ID for moves', async () => {
      access.detach();
      access = attach({
        tables: {
          notes: { objectType: 'document', ownerUnitOf: (r) => `${r.unit}` },
        },
      });
      await insertRows(dbOf(contexts.ada), 'notes', [
        line('d-north', 'north', 'a note'),
      ]);
      const notes = await db
        .ioFor(contexts.ada as never)
        .readRows({ table: 'notes', where: {} });
      expect(ids(notes, 'notes')).toEqual(['d-north']);
    });

    it('check a bulk of parts once at their parent', async () => {
      const asked: string[] = [];
      access.detach();
      access = attach({
        workflow: {
          stateRules: (request: AccessRequest) => {
            asked.push(request.object.id);
            return undefined;
          },
        },
      });

      const lines = Array.from({ length: 1000 }, (_, i) =>
        line('d-north', 'north', `line ${i}`),
      );
      await db.ioFor(contexts.ada as never).write({
        data: { lines: { _type: 'components', _data: lines } } as never,
      });
      expect(asked).toEqual(['d-north']);

      asked.length = 0;
      const read = await db
        .ioFor(contexts.ada as never)
        .readRows({ table: 'lines', where: {} });
      expect(ids(read, 'lines')).toHaveLength(1000);
      expect(asked).toEqual(['d-north']);

      await expect(
        db.ioFor(contexts.ada as never).write({
          data: {
            lines: {
              _type: 'components',
              _data: [
                line('d-north', 'north', 'ok'),
                line('d-south', 'south', 'no'),
              ],
            },
          } as never,
        }),
      ).rejects.toThrow('document d-south:');
    });
  });

  describe('writes to the rights tables and the org tables', () => {
    const rightsRefusal = (table: string) =>
      `table ${table}: only a trusted context writes the rights and the ` +
      'organization';

    const writeRows = (context: object, table: string, rows: Json[]) =>
      db.ioFor(context as never).write({
        data: { [table]: { _type: 'components', _data: rows } } as never,
      });

    it('are refused when a session releases itself an object', async () => {
      const error = await insertRows(dbOf(contexts.bob), 'shares', [
        {
          id: 's-bob',
          objectType: 'document',
          objectId: 'd-north',
          principalType: 'user',
          principalId: 'bob',
          access: 'write',
          mode: 'link',
        },
      ]).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(DbHookRefusedError);
      expect((error as DbHookRefusedError).reason).toBe(
        rightsRefusal('shares'),
      );
      expect(await readDocuments(contexts.bob)).toEqual([
        'd-south',
        'd-south-shared',
      ]);
    });

    it('are refused when a session assigns itself a role', async () => {
      await expect(
        insertRows(dbOf(contexts.bob), 'roleAssignments', [
          {
            id: 'ra-bob-2',
            principalType: 'user',
            principalId: 'bob',
            roleId: 'editor',
            scopeUnit: 'company',
          },
        ]),
      ).rejects.toThrow(rightsRefusal('roleAssignments'));
      expect(await readDocuments(contexts.bob)).toHaveLength(2);
    });

    it('are refused for every table and its insert history', async () => {
      const tables = Object.values(accessTableKeys).flatMap((k) => [
        k,
        historyKey(k),
      ]);
      for (const table of tables) {
        await expect(
          writeRows(contexts.dan, table, [{ id: 'x' }]),
        ).rejects.toThrow(rightsRefusal(table));
      }
    });

    it('are refused without a subject too', async () => {
      await expect(writeRows({}, 'memberships', [{ id: 'x' }])).rejects.toThrow(
        rightsRefusal('memberships'),
      );
    });

    it('follow the replaced table keys', async () => {
      access.detach();
      access = attach({ tableKeys: { shares: 'releases' } });
      await expect(
        writeRows(contexts.ada, 'releases', [{ id: 'x' }]),
      ).rejects.toThrow(rightsRefusal('releases'));
      await writeRows(contexts.ada, 'shares', [{ id: 'x' }]);
    });

    it('pass for a trusted context', async () => {
      await insertRows(db, 'shares', [
        {
          id: 's-bob',
          objectType: 'document',
          objectId: 'd-north',
          principalType: 'user',
          principalId: 'bob',
          access: 'read',
          mode: 'link',
        },
      ]);
      expect(await readDocuments(contexts.bob)).toContain('d-north');
    });

    it('may be read by a session', async () => {
      const read = await db
        .ioFor(contexts.bob as never)
        .readRows({ table: 'shares', where: {} });
      expect(ids(read, 'shares')).toEqual(['s-1']);
    });
  });

  describe('objects', () => {
    it('without an Owner Unit are refused', async () => {
      access.detach();
      access = attach({ tables: { documents: { objectType: 'document' } } });
      expect(await readDocuments(contexts.dan)).toEqual([]);
      await expect(
        insertRows(dbOf(contexts.ada), 'documents', [
          { id: 'd-y', title: 'Y' },
        ]),
      ).rejects.toThrow('document d-y: the object names no Owner Unit');
    });

    it('take the Owner Unit of the options', async () => {
      access.detach();
      access = attach({
        tables: { documents: { objectType: 'document' } },
        ownerUnit: 'south',
      });
      expect(await readDocuments(contexts.bob)).toHaveLength(5);
      expect(await readDocuments(contexts.ada)).toEqual(['d-south-shared']);

      access.detach();
      access = attach({
        tables: { documents: { objectType: 'document' } },
        ownerUnit: 'north',
      });
      await insertRows(dbOf(contexts.ada), 'documents', [
        { id: 'd-south', title: 'Taken', unit: 'north' },
      ]);
      expect(await readDocuments(contexts.ada)).toContain('d-south');
    });

    it('without an ID are named by their hash', async () => {
      access.detach();
      access = attach({
        tables: { notes: { objectType: 'document' } },
        ownerUnit: 'north',
      });
      await insertRows(db, 'notes', [line('d-north', 'north', 'a note')]);
      const data = await db
        .ioFor(contexts.bob as never)
        .readRows({ table: 'notes', where: {} });
      expect(ids(data, 'notes')).toEqual([]);

      const error = await insertRows(dbOf(contexts.bob), 'notes', [
        line('d-north', 'north', 'b'),
      ]).catch((e: DbHookRefusedError) => e.reason);
      expect(error).toMatch(/^document [\w-]{22}: /);
    });
  });

  describe('rights data', () => {
    it('is read again after its tables changed', async () => {
      expect(await readDocuments(contexts.bob)).toHaveLength(2);
      await insertRows(db, 'roleAssignments', [
        {
          id: 'ra-bob-2',
          principalType: 'user',
          principalId: 'bob',
          roleId: 'reader',
          scopeUnit: 'north',
        },
      ]);
      expect(await readDocuments(contexts.bob)).toHaveLength(4);
    });

    it('is read again after refresh()', async () => {
      const before = await access.snapshot();
      expect(await access.snapshot()).toBe(before);
      access.refresh();
      expect(await access.snapshot()).not.toBe(before);
    });

    it('is read again when it changed while it was read', async () => {
      const first = access.snapshot();
      access.refresh();
      const second = access.snapshot();
      expect(await first).toBe(await second);
      expect(await access.snapshot()).toBe(await second);
    });

    it('is read again after a failed read', async () => {
      const failing = Object.create(io) as Io;
      let fail = true;
      failing.tableExists = async (key) => {
        if (fail) throw new Error('offline');
        return io.tableExists(key);
      };
      access.detach();
      access = attach({ io: failing });
      await expect(access.snapshot()).rejects.toThrow('offline');
      fail = false;
      expect((await access.snapshot()).userIds.size).toBe(4);
    });

    it('keeps the newer read when an older one fails', async () => {
      const failing = Object.create(io) as Io;
      let calls = 0;
      failing.tableExists = async (key) => {
        if (calls++ === 0) throw new Error('offline');
        return io.tableExists(key);
      };
      access.detach();
      access = attach({ io: failing });
      const first = access.snapshot();
      access.refresh();
      const second = access.snapshot();
      await expect(first).rejects.toThrow('offline');
      expect(await access.snapshot()).toBe(await second);
    });
  });

  describe('decide()', () => {
    it('decides about the object of a row', async () => {
      const row = { id: 'd-north-1', unit: 'north-1' };
      const yes = await access.decide(contexts.ada, 'write', 'documents', row);
      expect(yes.allowed).toBe(true);
      expect(yes.ref).toBe((await access.snapshot()).ref);

      const no = await access.decide(contexts.bob, 'write', 'documents', row);
      expect(no.allowed).toBe(false);
      expect(no.rule).toBe('noRight');
    });

    it('refuses without a subject and for unprotected tables', async () => {
      const row = { id: 'd-north', unit: 'north' };
      expect(await access.decide({}, 'read', 'documents', row)).toMatchObject({
        allowed: false,
        rule: 'noSubject',
        reason: 'the context names no user',
      });
      expect(
        await access.decide(contexts.ada, 'read', 'notes', row),
      ).toMatchObject({
        allowed: false,
        rule: 'table',
        reason: 'the table notes is not protected',
      });
    });

    it('takes no member of the object prototype for a table', async () => {
      const decision = await access.decide(
        contexts.ada,
        'read',
        'constructor',
        {},
      );
      expect(decision.rule).toBe('table');
    });

    it('passes time, connection and guards to can()', async () => {
      const seen: AccessRequest[] = [];
      access.detach();
      access = attach({
        now: () => 42,
        online: () => false,
        lock: (request) => {
          seen.push(request);
          return undefined;
        },
      });
      await access.decide(contexts.ada, 'read', 'documents', {
        id: 'd-north',
        unit: 'north',
      });
      expect(seen[0].ctx).toMatchObject({ time: 42, online: false });
    });
  });

  describe('detach()', () => {
    it('removes the hooks', async () => {
      access.detach();
      expect(await readDocuments({})).toHaveLength(5);
      expect(db.events.hasWriteObservers).toBe(false);
    });
  });

  describe('example()', () => {
    it('protects documents of unit-a on an empty Io', async () => {
      const example = await AccessDb.example();
      expect(example.events.hasReadHooks).toBe(true);
      await expect(
        example.events
          .io(example.io)
          .readRows({ table: 'documents', where: {} }),
      ).rejects.toThrow('the context names no user');
      const named = await AccessDb.example({ name: 'mine' });
      await expect(named.events.io(named.io).dump()).rejects.toThrow(
        'Hook "mine" refused dump',
      );
    });
  });

  it('runs before hooks of a lower priority', async () => {
    const order: string[] = [];
    db.events.beforeRead(() => {
      order.push('other');
    });
    access.detach();
    access = attach({
      subjectOf: () => {
        order.push('access');
        return { userId: 'dan', unitId: 'company', roleId: 'reader' };
      },
    });
    await readDocuments({});
    expect(order).toEqual(['access', 'other']);
  });
});
