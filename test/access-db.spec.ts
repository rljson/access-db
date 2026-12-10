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
    const trustedRefusal = (table: string) =>
      `table ${table}: only a trusted context writes the roles, the Units, ` +
      'the Unit infos, the sharing partners, the acceptances and the users';

    const eve = { user: 5, unit: 'north', role: 'admin' };

    const writeRows = (context: object, table: string, rows: Json[]) =>
      db.ioFor(context as never).write({
        data: { [table]: { _type: 'components', _data: rows } } as never,
      });

    const assignment = (
      id: string,
      roleId: string,
      scopeUnit: string,
      more: Json = {},
    ) => ({
      id,
      principalType: 'user',
      principalId: 'bob',
      roleId,
      scopeUnit,
      ...more,
    });

    const release = (id: string, objectId: string, more: Json = {}) => ({
      id,
      objectType: 'document',
      objectId,
      principalType: 'user',
      principalId: 'ada',
      access: 'read',
      mode: 'link',
      ...more,
    });

    beforeEach(async () => {
      await insertRows(db, 'users', [{ id: 'eve', shortId: 5 }]);
      await insertRows(db, 'roles', [
        {
          id: 'admin',
          rights: [
            { right: 'roleAssignment.admin' },
            { right: 'group.admin' },
            { right: 'membership.admin' },
            { right: 'document.read' },
            { right: 'document.write' },
            { right: 'document.share' },
          ],
        },
        {
          id: 'boss',
          rights: [
            { right: 'document.delete' },
            { right: 'document.archive', condition: 'creator' },
          ],
        },
      ]);
      await insertRows(db, 'memberships', [
        {
          id: 'm-eve',
          userId: 'eve',
          containerType: 'unit',
          containerId: 'north',
        },
      ]);
      await insertRows(db, 'roleAssignments', [
        {
          id: 'ra-eve',
          principalType: 'user',
          principalId: 'eve',
          roleId: 'admin',
          scopeUnit: 'north',
        },
      ]);
      await insertRows(db, 'groups', [{ id: 'g-north', unit: 'north' }]);
    });

    describe('to the roles, Units, partners, acceptances and users', () => {
      it('are refused for every session, insert histories included', async () => {
        const names = [
          'roles',
          'units',
          'unitInfos',
          'sharingPartners',
          'sharingAcceptances',
          'users',
        ] as const;
        for (const name of names) {
          for (const table of [accessTableKeys[name], historyKey(name)]) {
            await expect(writeRows(eve, table, [{ id: 'x' }])).rejects.toThrow(
              trustedRefusal(table),
            );
          }
        }
      });

      it('pass for a trusted context', async () => {
        await insertRows(db, 'roles', [{ id: 'new', rights: [] }]);
      });
    });

    describe('to the Role Assignments', () => {
      it('pass for an admin whose Scope contains the Scope Unit', async () => {
        await insertRows(dbOf(eve), 'roleAssignments', [
          assignment('ra-bob-n1', 'editor', 'north-1'),
        ]);
        expect(
          await readDocuments({ user: 2, unit: 'south', role: 'editor' }),
        ).toEqual(['d-north-1']);
      });

      it('are refused when a session assigns itself a role', async () => {
        await expect(
          insertRows(dbOf(contexts.bob), 'roleAssignments', [
            assignment('ra-bob-2', 'editor', 'company'),
          ]),
        ).rejects.toThrow(
          'roleAssignment ra-bob-2: role reader does not hold the right roleAssignment.admin',
        );
        expect(await readDocuments(contexts.bob)).toHaveLength(2);
      });

      it('are refused outside the Scope of the admin', async () => {
        await expect(
          insertRows(dbOf(eve), 'roleAssignments', [
            assignment('ra-bob-s', 'editor', 'south'),
          ]),
        ).rejects.toThrow('roleAssignment ra-bob-s:');
        await expect(
          writeRows(eve, 'roleAssignments', [
            {
              id: 'ra-x',
              principalType: 'user',
              principalId: 'bob',
              roleId: 'editor',
            },
          ]),
        ).rejects.toThrow('roleAssignment ra-x: Unit undefined is unknown');
      });

      it('are refused when the role grants more than the role of the session', async () => {
        await expect(
          insertRows(dbOf(eve), 'roleAssignments', [
            assignment('ra-boss', 'boss', 'north'),
          ]),
        ).rejects.toThrow(
          'roleAssignment ra-boss: the role boss grants document.delete, ' +
            'document.archive (creator) beyond the role admin of the session',
        );
      });

      it('are refused for an unknown role', async () => {
        await expect(
          insertRows(dbOf(eve), 'roleAssignments', [
            assignment('ra-nope', 'nope', 'north'),
          ]),
        ).rejects.toThrow('roleAssignment ra-nope: the role nope is unknown');
      });

      it('are refused when they change an assignment outside the Scope', async () => {
        await expect(
          insertRows(dbOf(eve), 'roleAssignments', [
            assignment('ra-bob', 'reader', 'north'),
          ]),
        ).rejects.toThrow('roleAssignment ra-bob:');
      });

      it('may be withdrawn with the right that grants them', async () => {
        const db = dbOf(eve);
        const row = assignment('ra-bob-n', 'editor', 'north');
        await insertRows(db, 'roleAssignments', [row]);
        const bobEditor = { user: 2, unit: 'south', role: 'editor' };
        expect(await readDocuments(bobEditor)).toEqual([
          'd-north',
          'd-north-1',
        ]);

        await insertRows(db, 'roleAssignments', [{ ...row, revoked: true }]);
        await expect(readDocuments(bobEditor)).resolves.toEqual([]);
      });

      it('check many rows in one write', async () => {
        const rows = Array.from({ length: 20 }, (_, i) =>
          assignment(`ra-many-${i}`, 'reader', 'north-1'),
        );
        await writeRows(eve, 'roleAssignments', rows);
        await expect(
          writeRows(eve, 'roleAssignments', [
            ...rows,
            assignment('ra-bob', 'reader', 'north-1'),
          ]),
        ).rejects.toThrow('roleAssignment ra-bob:');
      });

      it('are refused for a row without id', async () => {
        await expect(
          writeRows(eve, 'roleAssignments', [{ roleId: 'reader' }]),
        ).rejects.toThrow('table roleAssignments: a row names no id');
      });
    });

    describe('to the insert histories', () => {
      const hashOf = async (table: string, id: string) => {
        const data = await io.readRows({ table, where: { id } });
        return (data[table] as unknown as { _data: Json[] })._data[0]
          ._hash as string;
      };

      const history = (table: string, ref: string) => ({
        [`${table}Ref`]: ref,
        timeId: `${Date.now() + 1000}:x`,
        route: `/${table}`,
      });

      it('are checked like the row they refer to', async () => {
        const ref = await hashOf('roleAssignments', 'ra-bob');
        await expect(
          writeRows(eve, historyKey('roleAssignments'), [
            history('roleAssignments', ref),
          ]),
        ).rejects.toThrow('roleAssignment ra-bob:');

        const own = await hashOf('roleAssignments', 'ra-eve');
        await expect(
          writeRows(contexts.bob, historyKey('roleAssignments'), [
            history('roleAssignments', own),
          ]),
        ).rejects.toThrow('roleAssignment ra-eve:');
      });

      it('are refused when they refer to an unknown row', async () => {
        await expect(
          writeRows(eve, historyKey('groups'), [history('groups', 'nope')]),
        ).rejects.toThrow(
          'table groupsInsertHistory: the row nope of groups is unknown',
        );
      });
    });

    describe('to the groups', () => {
      it('need group.admin on the Unit of the group', async () => {
        await insertRows(dbOf(eve), 'groups', [
          { id: 'g-n1', unit: 'north-1' },
        ]);
        await expect(
          insertRows(dbOf(eve), 'groups', [{ id: 'g-s', unit: 'south' }]),
        ).rejects.toThrow('group g-s:');
      });
    });

    describe('to the memberships', () => {
      const membership = (
        id: string,
        containerType: string,
        containerId: string,
      ) => ({
        id,
        userId: 'bob',
        containerType,
        containerId,
      });

      it('need membership.admin on the Unit of the container', async () => {
        await insertRows(db, 'roleAssignments', [
          {
            id: 'ra-g-reader',
            principalType: 'group',
            principalId: 'g-north',
            roleId: 'reader',
            scopeUnit: 'north',
          },
        ]);
        await insertRows(dbOf(eve), 'memberships', [
          membership('m-1', 'group', 'g-north'),
          membership('m-2', 'unit', 'north-1'),
        ]);
        await expect(
          insertRows(dbOf(eve), 'memberships', [
            membership('m-3', 'unit', 'south'),
          ]),
        ).rejects.toThrow('membership m-3:');
      });

      it('are refused for an unknown container', async () => {
        for (const [type, id] of [
          ['group', 'g-x'],
          ['unit', 'nowhere'],
          ['team', 't-1'],
        ]) {
          await expect(
            insertRows(dbOf(eve), 'memberships', [membership('m-x', type, id)]),
          ).rejects.toThrow(
            `membership m-x: the container ${type} ${id} is unknown`,
          );
        }
      });

      it('are refused when the container holds a role beyond the session', async () => {
        await insertRows(db, 'roleAssignments', [
          {
            id: 'ra-g',
            principalType: 'group',
            principalId: 'g-north',
            roleId: 'boss',
            scopeUnit: 'north',
          },
        ]);
        await expect(
          insertRows(dbOf(eve), 'memberships', [
            membership('m-4', 'group', 'g-north'),
          ]),
        ).rejects.toThrow(
          'membership m-4: group g-north holds a role that the role boss grants',
        );
      });
    });

    describe('to the releases', () => {
      it('pass for a free direction of the share rule', async () => {
        await insertRows(dbOf(eve), 'shares', [
          release('s-ada', 'd-north'),
          release('s-n1', 'd-north', {
            principalType: 'unit',
            principalId: 'north-1',
          }),
          release('s-g', 'd-north', {
            principalType: 'group',
            principalId: 'g-north',
          }),
        ]);
      });

      it('are refused when a session releases itself an object', async () => {
        await expect(
          insertRows(dbOf(contexts.bob), 'shares', [
            release('s-bob', 'd-north', {
              principalId: 'bob',
              access: 'write',
            }),
          ]),
        ).rejects.toThrow('document d-north:');
        expect(await readDocuments(contexts.bob)).toEqual([
          'd-south',
          'd-south-shared',
        ]);
      });

      it('are refused when the share rule forbids the receiver', async () => {
        await expect(
          insertRows(dbOf(eve), 'shares', [
            release('s-s', 'd-north', {
              principalType: 'unit',
              principalId: 'south',
            }),
          ]),
        ).rejects.toThrow(
          'share s-s: sharing document across from Unit north to Unit south needs a sharing partner entry',
        );

        await insertRows(db, 'memberships', [
          {
            id: 'm-dan-s',
            userId: 'dan',
            containerType: 'unit',
            containerId: 'south',
          },
        ]);
        await expect(
          insertRows(dbOf(eve), 'shares', [
            release('s-dan', 'd-north', { principalId: 'dan' }),
          ]),
        ).rejects.toThrow('share s-dan: sharing document');
      });

      it('pass when one Unit of the receiving user may receive', async () => {
        await insertRows(db, 'memberships', [
          {
            id: 'm-bob-n1',
            userId: 'bob',
            containerType: 'unit',
            containerId: 'north-1',
          },
        ]);
        await insertRows(dbOf(eve), 'shares', [
          release('s-bob', 'd-north', { principalId: 'bob' }),
        ]);
        expect(await readDocuments(contexts.bob)).toContain('d-north');
      });

      it('are refused for a receiver without a known Unit', async () => {
        for (const [type, id] of [
          ['user', 'nobody'],
          ['group', 'g-x'],
          ['robot', 'r-1'],
        ]) {
          await expect(
            insertRows(dbOf(eve), 'shares', [
              release('s-x', 'd-north', {
                principalType: type,
                principalId: id,
              }),
            ]),
          ).rejects.toThrow(
            `share s-x: the ${type} ${id} belongs to no known Unit`,
          );
        }
      });

      it('are refused for an unknown object', async () => {
        await expect(
          insertRows(dbOf(eve), 'shares', [release('s-x', 'd-x')]),
        ).rejects.toThrow('share s-x: document d-x is unknown');
        await expect(
          insertRows(dbOf(eve), 'shares', [
            release('s-x', 'i-1', { objectType: 'invoice' }),
          ]),
        ).rejects.toThrow(
          'share s-x: no protected table holds objects of type invoice',
        );
      });

      describe('name objects like can()', () => {
        const hashOf = async (table: string, where: Record<string, string>) => {
          const data = await io.readRows({ table, where });
          return (data[table] as unknown as { _data: Json[] })._data[0]
            ._hash as string;
        };

        beforeEach(async () => {
          access.detach();
          access = attach({
            tables: {
              documents: {
                objectType: 'document',
                ownerUnitOf: (r) => r.unit as string,
              },
              notes: {
                objectType: 'document',
                ownerUnitOf: (r) => r.unit as string,
              },
            },
          });
        });

        it('find an object without ID by its hash', async () => {
          await insertRows(db, 'notes', [line('n', 'north', 'a note')]);
          const hash = await hashOf('notes', { unit: 'north' });
          await insertRows(dbOf(eve), 'shares', [release('s-h', hash)]);
        });

        it('do not find an object with ID by its hash', async () => {
          const hash = await hashOf('documents', { id: 'd-north' });
          await expect(
            insertRows(dbOf(eve), 'shares', [release('s-h', hash)]),
          ).rejects.toThrow(`share s-h: document ${hash} is unknown`);
        });

        it('need the right for every object of the same ID', async () => {
          // A row with ID in north takes the name of an object in another table
          await insertRows(db, 'notes', [line('n', 'south', 'a note')]);
          const note = await hashOf('notes', { unit: 'south' });
          await insertRows(dbOf(eve), 'documents', [
            { id: note, title: 'decoy', unit: 'north' },
          ]);
          await expect(
            insertRows(dbOf(eve), 'shares', [release('s-n', note)]),
          ).rejects.toThrow(`document ${note}:`);

          // ... or of an object without ID in the same table
          await insertRows(db, 'documents', [
            { title: 'south', unit: 'south' },
          ]);
          const doc = await hashOf('documents', { title: 'south' });
          await insertRows(dbOf(eve), 'documents', [
            { id: doc, title: 'decoy', unit: 'north' },
          ]);
          await expect(
            insertRows(dbOf(eve), 'shares', [release('s-d', doc)]),
          ).rejects.toThrow(`document ${doc}:`);
        });

        it('check the share rule for every object of the same ID', async () => {
          await insertRows(db, 'documents', [{ id: 'd-both', unit: 'north' }]);
          await insertRows(db, 'documents', [
            { id: 'd-both', unit: 'north-1' },
          ]);
          await expect(
            insertRows(dbOf(eve), 'shares', [
              release('s-b', 'd-both', {
                principalType: 'unit',
                principalId: 'north',
              }),
            ]),
          ).rejects.toThrow('share s-b: sharing document');
        });
      });

      it('are refused for an object without an Owner Unit', async () => {
        access.detach();
        access = attach({
          tables: { documents: { objectType: 'document' } },
        });
        await expect(
          insertRows(dbOf(eve), 'shares', [release('s-o', 'd-north')]),
        ).rejects.toThrow('share s-o: document d-north names no Owner Unit');
      });

      it('may be withdrawn although the share rule forbids them now', async () => {
        const row = release('s-s', 'd-north', {
          principalType: 'unit',
          principalId: 'south',
        });
        await insertRows(db, 'shares', [row]);
        await insertRows(dbOf(eve), 'shares', [{ ...row, revoked: true }]);
      });

      it('follow the replaced table keys', async () => {
        access.detach();
        access = attach({ tableKeys: { shares: 'releases' } });
        await expect(writeRows(eve, 'releases', [{ id: 'x' }])).rejects.toThrow(
          'share x: no protected table holds objects of type undefined',
        );
        await writeRows(contexts.ada, 'shares', [{ id: 'x' }]);
      });
    });

    it('are refused without a subject', async () => {
      await expect(writeRows({}, 'memberships', [{ id: 'x' }])).rejects.toThrow(
        'the context names no user',
      );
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
