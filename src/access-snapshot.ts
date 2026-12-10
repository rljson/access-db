// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import {
  AccessData,
  type PrincipalType,
  principalKey,
  type RoleAssignmentRow,
  type RoleRow,
  type ShareRow,
} from '@rljson/access-control';
import { hsh } from '@rljson/hash';
import type { Io } from '@rljson/io';
import type { Json } from '@rljson/json';
import {
  type GroupRow,
  type MembershipRow,
  Org,
  type SharingAcceptanceRow,
  type SharingPartnerRow,
  type UnitInfoNode,
  type UnitRow,
  unitRowsFromTree,
  type UnitTreeNode,
} from '@rljson/org';

import { type AccessTableKeys, tableKeys } from './access-tables.ts';

// #############################################################################
/** The rights data and the organization, read from their tables at one time */
export interface AccessSnapshot {
  /** The rights data `can()` decides with */
  readonly data: AccessData;

  /** The organization, the `OrgResolver` of `can()` */
  readonly org: Org;

  /** The user ID of every short user ID */
  readonly userIds: ReadonlyMap<number, string>;

  /** The Unit of every group */
  readonly groupUnits: ReadonlyMap<string, string>;

  /**
   * The roles assigned to a Principal, not withdrawn
   * @param type - The kind of Principal
   * @param id - The ID of the Principal
   */
  roleIdsOf(type: PrincipalType, id: string): readonly string[];

  /** The ref of the rows read: a hash over the hashes of all tables read */
  readonly ref: string;

  /** What could not be read, e.g. a missing node of the Unit Tree */
  readonly issues: readonly string[];
}

// .............................................................................
/**
 * Reads the rights tables and the org tables of an Io and builds the rights
 * data and the organization from them.
 *
 * - A missing table counts as empty.
 * - The rows of a head table are ordered by their latest insert in the
 *   insert history, so that for every ID the newest row counts. Rows
 *   without an insert history entry come first, ordered by their hash.
 * - The Unit Tree of every Tenant is read from the newest insert of its
 *   Root Unit node in the insert history of the trees table.
 * @param io - The Io to read from. Its reads must not pass the access hook.
 * @param keys - Table keys to replace
 */
export const readAccessSnapshot = async (
  io: Io,
  keys: Partial<AccessTableKeys> = {},
): Promise<AccessSnapshot> => {
  const k = tableKeys(keys);
  const hashes: string[] = [];
  const read = async (key: string) => {
    const table = await readTable(io, key);
    hashes.push(table.hash);
    return table;
  };
  const heads = async <T>(key: string): Promise<T[]> =>
    orderByHistory(await read(key), await readTable(io, historyKey(key)), key);

  const roles = await heads<RoleRow>(k.roles);
  const roleAssignments = await heads<RoleAssignmentRow>(k.roleAssignments);
  const shares = await heads<ShareRow>(k.shares);
  const groups = await heads<GroupRow>(k.groups);
  const memberships = await heads<MembershipRow>(k.memberships);
  const sharingPartners = await heads<SharingPartnerRow>(k.sharingPartners);
  const sharingAcceptances = await heads<SharingAcceptanceRow>(
    k.sharingAcceptances,
  );
  const users = await heads<{ id: string; shortId: number }>(k.users);

  const nodes = await read(k.units);
  const infos = await read(k.unitInfos);
  const unitHistory = await readTable(io, historyKey(k.units));
  const { units, issues } = readUnits(
    nodes.rows as unknown as UnitTreeNode[],
    infos.rows as unknown as UnitInfoNode[],
    unitHistory.rows,
    refColumn(k.units),
  );

  const org = new Org({
    units,
    groups,
    memberships,
    sharingPartners,
    sharingAcceptances,
  });

  const assigned = new Map<string, string[]>();
  for (const row of lastPerId(roleAssignments)) {
    if (row.revoked) continue;
    const key = principalKey(row.principalType, row.principalId);
    assigned.set(key, [...(assigned.get(key) ?? []), row.roleId]);
  }

  return {
    data: new AccessData({ roles, roleAssignments, shares }),
    org,
    userIds: new Map(users.map((u) => [u.shortId, u.id])),
    groupUnits: new Map(lastPerId(groups).map((g) => [g.id, g.unit])),
    roleIdsOf: (type, id) => assigned.get(principalKey(type, id)) ?? [],
    ref: hsh<Json>({ tables: hashes }, { updateExistingHashes: true })
      ._hash as string,
    issues: [...issues, ...org.issues],
  };
};

// .............................................................................
/**
 * The key of the insert history table of a table
 * @param key - The table
 */
export const historyKey = (key: string): string => `${key}InsertHistory`;

// .............................................................................
/**
 * The column of an insert history row that holds the ref of the inserted row
 * @param key - The table
 */
export const refColumn = (key: string): string =>
  `${key.charAt(0).toLowerCase()}${key.slice(1)}Ref`;

// ######################
// Private
// ######################

interface _Table {
  readonly rows: Json[];
  readonly hash: string;
}

// .............................................................................
/** The last row of every ID, rows passed oldest first */
const lastPerId = <T extends { readonly id: string }>(
  rows: readonly T[],
): T[] => [...new Map(rows.map((r) => [r.id, r])).values()];

// .............................................................................
const readTable = async (io: Io, key: string): Promise<_Table> => {
  if (!(await io.tableExists(key))) return { rows: [], hash: '' };
  const table = (await io.dumpTable({ table: key }))[key] as unknown as {
    _data: Json[];
    _hash?: string;
  };
  return { rows: table._data, hash: table._hash ?? '' };
};

// .............................................................................
/** The insert time of an insert history row, comparable */
interface _Time {
  readonly ms: number;
  readonly timeId: string;
}

const timeOf = (row: Json): _Time => {
  const timeId = String(row.timeId);
  const ms = Number(timeId.split(':')[0]);
  return { ms: Number.isFinite(ms) ? ms : 0, timeId };
};

const compareStrings = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const compareTimes = (a: _Time, b: _Time): number =>
  a.ms - b.ms || compareStrings(a.timeId, b.timeId);

// .............................................................................
/** Orders the insert history rows oldest first */
const sortedHistory = (rows: Json[]): { row: Json; time: _Time }[] =>
  rows
    .map((row) => ({ row, time: timeOf(row) }))
    .sort((a, b) => compareTimes(a.time, b.time));

// .............................................................................
const orderByHistory = <T>(
  table: _Table,
  history: _Table,
  key: string,
): T[] => {
  const column = refColumn(key);
  const latest = new Map<string, _Time>();
  for (const { row, time } of sortedHistory(history.rows)) {
    latest.set(String(row[column]), time);
  }

  const none: _Time = { ms: -Infinity, timeId: '' };
  return table.rows
    .map((row) => ({ row, time: latest.get(row._hash as string) ?? none }))
    .sort(
      (a, b) =>
        compareTimes(a.time, b.time) ||
        compareStrings(a.row._hash as string, b.row._hash as string),
    )
    .map(({ row }) => row as T);
};

// .............................................................................
const readUnits = (
  nodes: UnitTreeNode[],
  infos: UnitInfoNode[],
  history: Json[],
  column: string,
): { units: UnitRow[]; issues: string[] } => {
  const byHash = new Map(nodes.map((n) => [n._hash, n]));

  // The newest Root Unit node of every Tenant
  const roots = new Map<string, string>();
  for (const { row } of sortedHistory(history)) {
    const rootHash = String(row[column]);
    roots.set(byHash.get(rootHash)?.id ?? rootHash, rootHash);
  }

  const units: UnitRow[] = [];
  const issues: string[] = [];
  for (const rootHash of roots.values()) {
    const result = unitRowsFromTree({ nodes, rootHash, infos });
    units.push(...result.units);
    issues.push(...result.issues);
  }
  return { units, issues };
};
