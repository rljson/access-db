// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import type {
  RoleAssignmentRow,
  RoleRow,
  ShareRow,
} from '@rljson/access-control';
import { Db } from '@rljson/db';
import { hsh } from '@rljson/hash';
import { IoMem } from '@rljson/io';
import type { Json } from '@rljson/json';
import type { MembershipRow, UnitInfo, UnitRow } from '@rljson/org';
import { Route, type TableCfg } from '@rljson/rljson';

import {
  accessTableCfgs,
  type AccessTableKeys,
  tableKeys,
  unitTreeNodes,
} from '../src/index.ts';

// .............................................................................
/** The context of the setup, which the access check trusts */
export const setupContext = { type: 'service', service: 'setup', user: 1 };

/** True for the setup context */
export const isSetup = (context: { [key: string]: unknown }): boolean =>
  context.service === 'setup';

// .............................................................................
/** A protected table of documents; `unit` is the Owner Unit */
export const documentsCfg: TableCfg = {
  key: 'documents',
  type: 'components',
  columns: [
    { key: '_hash', type: 'string', titleLong: 'Hash', titleShort: 'Hash' },
    { key: 'id', type: 'string', titleLong: 'ID', titleShort: 'ID' },
    { key: 'title', type: 'string', titleLong: 'Title', titleShort: 'Title' },
    { key: 'unit', type: 'string', titleLong: 'Unit', titleShort: 'Unit' },
  ],
  isHead: true,
  isRoot: true,
  isShared: false,
};

/** The lines of the documents: parts, checked at their document */
export const linesCfg: TableCfg = {
  key: 'lines',
  type: 'components',
  columns: [
    { key: '_hash', type: 'string', titleLong: 'Hash', titleShort: 'Hash' },
    {
      key: 'documentId',
      type: 'string',
      titleLong: 'Document',
      titleShort: 'Doc',
    },
    { key: 'unit', type: 'string', titleLong: 'Unit', titleShort: 'Unit' },
    { key: 'text', type: 'string', titleLong: 'Text', titleShort: 'Text' },
  ],
  isHead: false,
  isRoot: false,
  isShared: true,
};

/** A table nobody protects */
export const notesCfg: TableCfg = {
  ...linesCfg,
  key: 'notes',
};

// .............................................................................
/**
 * Inserts rows into a components table, one insert per row
 * @param db - The Db
 * @param table - The table
 * @param rows - The rows
 */
export const insertRows = async (
  db: Db,
  table: string,
  rows: readonly object[],
): Promise<void> => {
  for (const row of rows) {
    await db.insert(Route.fromFlat(`/${table}`), {
      [table]: { _type: 'components', _data: [row as Json] },
    } as unknown as Json);
  }
};

// .............................................................................
/**
 * Inserts the Units of one Tenant as a tree, with their infos
 * @param db - The Db
 * @param units - The Units, the Root Unit first
 * @param keys - The table keys
 */
export const insertUnits = async (
  db: Db,
  units: readonly UnitRow[],
  keys: AccessTableKeys = tableKeys(),
): Promise<void> => {
  const infoRefs: Record<string, string> = {};
  for (const unit of units) {
    if (!unit.info) continue;
    const info = hsh<UnitInfo & Json>({ ...unit.info });
    await insertRows(db, keys.unitInfos, [unit.info]);
    infoRefs[unit.id] = info._hash as string;
  }
  await db.insertTrees(keys.units, unitTreeNodes(units, infoRefs));
};

// .............................................................................
/** Units of the Tenant `company` */
export const companyUnits: UnitRow[] = [
  { id: 'company' },
  { id: 'north', parent: 'company', info: { category: 'region' } },
  { id: 'north-1', parent: 'north', info: { function: 'store' } },
  { id: 'south', parent: 'company', info: { category: 'region' } },
];

/** Units of the Tenant `other` */
export const otherUnits: UnitRow[] = [{ id: 'other' }];

/** The users with their short IDs */
export const users = [
  { id: 'ada', shortId: 1, displayName: 'Ada' },
  { id: 'bob', shortId: 2, displayName: 'Bob' },
  { id: 'cy', shortId: 3, displayName: 'Cy' },
  { id: 'dan', shortId: 4, displayName: 'Dan' },
];

/** Who is a member of which Unit */
export const memberships: MembershipRow[] = [
  ['ada', 'north'],
  ['bob', 'south'],
  ['cy', 'other'],
  ['dan', 'company'],
].map(([userId, unit]) => ({
  id: `m-${userId}`,
  userId,
  containerType: 'unit' as const,
  containerId: unit,
}));

/** The roles */
export const roles: RoleRow[] = [
  {
    id: 'editor',
    name: 'Editor',
    rights: [{ right: 'document.read' }, { right: 'document.write' }],
  },
  { id: 'reader', name: 'Reader', rights: [{ right: 'document.read' }] },
];

/** The Role Assignments */
export const roleAssignments: RoleAssignmentRow[] = [
  ['ada', 'editor', 'north'],
  ['bob', 'reader', 'south'],
  ['cy', 'editor', 'other'],
  ['dan', 'reader', 'company'],
].map(([user, roleId, scopeUnit]) => ({
  id: `ra-${user}`,
  principalType: 'user' as const,
  principalId: user,
  roleId,
  scopeUnit,
}));

/** One document of `south` is released to `ada` for reading */
export const shares: ShareRow[] = [
  {
    id: 's-1',
    objectType: 'document',
    objectId: 'd-south-shared',
    principalType: 'user',
    principalId: 'ada',
    access: 'read',
    mode: 'link',
  },
];

/** The documents and their Owner Units */
export const documents = [
  { id: 'd-north', title: 'North', unit: 'north' },
  { id: 'd-north-1', title: 'North 1', unit: 'north-1' },
  { id: 'd-south', title: 'South', unit: 'south' },
  { id: 'd-south-shared', title: 'South, shared', unit: 'south' },
  { id: 'd-other', title: 'Other', unit: 'other' },
];

/** The contexts of the users, as a session passes them */
export const contexts = {
  ada: { user: 1, unit: 'north', role: 'editor' },
  bob: { user: 2, unit: 'south', role: 'reader' },
  cy: { user: 3, unit: 'other', role: 'editor' },
  dan: { user: 4, unit: 'company', role: 'reader' },
};

// .............................................................................
/**
 * Creates an in-memory Db with the rights tables, the org tables and the
 * tables `documents`, `lines` and `notes`
 * @param options - Leave out the rows of the example world
 */
export const createWorld = async (
  options: { readonly empty?: boolean } = {},
): Promise<{ io: IoMem; db: Db }> => {
  const io = new IoMem();
  await io.init();
  await io.isReady();
  const db = new Db(io, { context: setupContext });

  for (const cfg of [...accessTableCfgs(), documentsCfg, linesCfg, notesCfg]) {
    await db.core.createTableWithInsertHistory(cfg);
  }
  if (options.empty) return { io, db };

  await insertUnits(db, companyUnits);
  await insertUnits(db, otherUnits);
  await insertRows(db, 'users', users);
  await insertRows(db, 'memberships', memberships);
  await insertRows(db, 'roles', roles);
  await insertRows(db, 'roleAssignments', roleAssignments);
  await insertRows(db, 'shares', shares);
  await insertRows(db, 'documents', documents);
  return { io, db };
};
