// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import {
  type AccessObject,
  type Decision,
  type PrincipalType,
  type RoleRight,
  type RoleRow,
  rightsBeyond,
  type ShareAccess,
  type ShareMode,
  type Subject,
} from '@rljson/access-control';
import type { Json } from '@rljson/json';

import {
  type AccessSnapshot,
  historyKey,
  refColumn,
} from './access-snapshot.ts';
import type { AccessTableKeys } from './access-tables.ts';

// #############################################################################
/**
 * The rights tables and org tables a session writes when its subject may.
 * The other ones only a trusted context writes.
 */
export const sessionWritableTables = [
  'roleAssignments',
  'groups',
  'memberships',
  'shares',
] as const satisfies readonly (keyof AccessTableKeys)[];

/** A rights table or org table a session writes when its subject may */
export type SessionWritableTable = (typeof sessionWritableTables)[number];

// #############################################################################
/** What the check of a write to the rights tables and org tables needs */
export interface RightsWrites {
  /** The table keys */
  readonly keys: AccessTableKeys;

  /** The rights data and the organization */
  readonly snapshot: AccessSnapshot;

  /** Who writes */
  readonly subject: Subject;

  /** `can()` for the subject with the rights data of the snapshot */
  readonly can: (action: string, object: AccessObject) => Decision;

  /** Reads the stored rows of a table whose column holds one of the values */
  readonly storedRows: (
    table: string,
    column: string,
    values: readonly string[],
  ) => Promise<Json[]>;

  /**
   * The Owner Units of all stored objects that `can()` names by this type and
   * ID, or why there are none
   */
  readonly ownerUnitsOf: (
    objectType: string,
    objectId: string,
  ) => Promise<
    { readonly ownerUnits: readonly string[] } | { readonly refuse: string }
  >;
}

// .............................................................................
/**
 * The table a key names: a rights table or org table, or the insert history
 * of one, or undefined for other tables
 * @param keys - The table keys
 * @param table - The key of the written table
 */
export const accessTableOf = (
  keys: AccessTableKeys,
  table: string,
): { name: keyof AccessTableKeys; history: boolean } | undefined => {
  for (const name of Object.keys(keys) as (keyof AccessTableKeys)[]) {
    if (keys[name] === table) return { name, history: false };
    if (historyKey(keys[name]) === table) return { name, history: true };
  }
  return undefined;
};

// .............................................................................
/**
 * Whether a session may write a rights table or org table when its subject
 * may
 * @param name - The name of the table
 */
export const isSessionWritable = (
  name: keyof AccessTableKeys,
): name is SessionWritableTable =>
  (sessionWritableTables as readonly string[]).includes(name);

// .............................................................................
/**
 * Checks the write of a session to a rights table or org table a session
 * may write, see {@link sessionWritableTables}.
 *
 * - Every written row and every stored version with the same `id` is
 *   checked: a change needs the right on what it replaces too. A withdrawal
 *   (`revoked: true`) needs the same right as the grant.
 * - `roleAssignments`: `roleAssignment.admin` on the Scope Unit, and the
 *   role grants no right beyond the role of the session.
 * - `groups`: `group.admin` on the Unit of the group.
 * - `memberships`: `membership.admin` on the Unit of the container, and the
 *   roles of the container grant no right beyond the role of the session.
 * - `shares`: `<objectType>.share` on the released object, and for a new
 *   release `mayShare()` from its Owner Unit to a Unit of the receiver.
 * - A row of an insert history is checked like the row it refers to:
 *   it makes that row the newest version.
 * @param w - What the check needs
 * @param name - The name of the table
 * @param history - Whether the rows are rows of its insert history
 * @param rows - The written rows
 * @returns Why the write is refused, or undefined when it passes
 */
export const checkRightsWrite = async (
  w: RightsWrites,
  name: SessionWritableTable,
  history: boolean,
  rows: readonly Json[],
): Promise<string | undefined> => {
  const table = w.keys[name];
  let written = rows;

  if (history) {
    const column = refColumn(table);
    const refs = [...new Set(rows.map((r) => String(r[column])))];
    written = await w.storedRows(table, '_hash', refs);
    const found = new Set(written.map((r) => r._hash));
    const missing = refs.find((ref) => !found.has(ref));
    if (missing !== undefined) {
      return `table ${historyKey(table)}: the row ${missing} of ${table} is unknown`;
    }
  }

  const ids: string[] = [];
  for (const row of written) {
    if (typeof row.id !== 'string') {
      return `table ${table}: a row names no id`;
    }
    ids.push(row.id);
  }

  for (const row of written) {
    const refusal = await checkRow(w, name, row, !row.revoked);
    if (refusal) return refusal;
  }

  const writtenHashes = new Set(written.map((r) => r._hash));
  for (const row of await w.storedRows(table, 'id', [...new Set(ids)])) {
    if (writtenHashes.has(row._hash)) continue;
    const refusal = await checkRow(w, name, row, false);
    if (refusal) return refusal;
  }

  return undefined;
};

// ######################
// Private
// ######################

const checkRow = async (
  w: RightsWrites,
  name: SessionWritableTable,
  row: Json,
  grants: boolean,
): Promise<string | undefined> => {
  const id = row.id as string;

  switch (name) {
    case 'roleAssignments': {
      const what = `roleAssignment ${id}`;
      const refusal = admin(w, 'roleAssignment', id, str(row.scopeUnit));
      if (refusal) return `${what}: ${refusal}`;
      const escalation = beyond(w, str(row.roleId));
      return escalation && `${what}: ${escalation}`;
    }

    case 'groups': {
      const refusal = admin(w, 'group', id, str(row.unit));
      return refusal && `group ${id}: ${refusal}`;
    }

    case 'memberships': {
      const what = `membership ${id}`;
      const type = str(row.containerType);
      const container = str(row.containerId);
      const unit = containerUnit(w.snapshot, type, container);
      if (unit === undefined) {
        return `${what}: the container ${type} ${container} is unknown`;
      }
      const refusal = admin(w, 'membership', id, unit);
      if (refusal) return `${what}: ${refusal}`;
      for (const roleId of w.snapshot.roleIdsOf(
        type as PrincipalType,
        container,
      )) {
        const escalation = beyond(w, roleId);
        if (escalation) {
          return `${what}: ${type} ${container} holds a role that ${escalation}`;
        }
      }
      return undefined;
    }

    case 'shares':
      return checkShare(w, row, grants);
  }
};

// .............................................................................
const checkShare = async (
  w: RightsWrites,
  row: Json,
  grants: boolean,
): Promise<string | undefined> => {
  const objectType = str(row.objectType);
  const objectId = str(row.objectId);
  const owners = await w.ownerUnitsOf(objectType, objectId);
  if ('refuse' in owners) return `share ${row.id as string}: ${owners.refuse}`;

  // A release opens every object of this type and ID: the session needs the
  // right for each of their Owner Units
  for (const ownerUnit of owners.ownerUnits) {
    const decision = w.can(`${objectType}.share`, {
      type: objectType,
      id: objectId,
      ownerUnit,
    });
    if (!decision.allowed) {
      return `${objectType} ${objectId}: ${decision.reason}`;
    }
  }
  if (!grants) return undefined;

  const type = str(row.principalType);
  const principal = str(row.principalId);
  const org = w.snapshot.org;
  const toUnits =
    type === 'user'
      ? org.unitsOf(principal)
      : type === 'unit' || type === 'group'
        ? [containerUnit(w.snapshot, type, principal) ?? []].flat()
        : [];
  if (toUnits.length === 0) {
    return `share ${row.id as string}: the ${type} ${principal} belongs to no known Unit`;
  }

  for (const ownerUnit of owners.ownerUnits) {
    const reason = shareRefusal(w, row, ownerUnit, toUnits);
    if (reason) return `share ${row.id as string}: ${reason}`;
  }
  return undefined;
};

// .............................................................................
/** Why the share rule forbids a release to every Unit, or undefined */
const shareRefusal = (
  w: RightsWrites,
  row: Json,
  ownerUnit: string,
  toUnits: readonly string[],
): string | undefined => {
  let reason = '';
  for (const toUnit of toUnits) {
    const decision = w.snapshot.org.mayShare({
      ownerUnit,
      toUnit,
      objectType: str(row.objectType),
      access: row.access as ShareAccess,
      mode: row.mode as ShareMode,
    });
    if (decision.allowed) return undefined;
    reason ||= decision.reason;
  }
  return reason;
};

// .............................................................................
/** Why the subject may not administer an object, or undefined if it may */
const admin = (
  w: RightsWrites,
  type: string,
  id: string,
  ownerUnit: string,
): string | undefined => {
  const decision = w.can(`${type}.admin`, { type, id, ownerUnit });
  return decision.allowed ? undefined : decision.reason;
};

// .............................................................................
/** Why a role grants more than the role of the session, or undefined */
const beyond = (w: RightsWrites, roleId: string): string | undefined => {
  const data = w.snapshot.data;
  const granted = data.role(roleId);
  if (!granted) return `the role ${roleId} is unknown`;

  // can() has already refused a session whose role holds no admin right
  /* v8 ignore next -- @preserve */
  const held: RoleRow = data.role(w.subject.roleId) ?? {
    id: w.subject.roleId,
    rights: [],
  };
  const rights = rightsBeyond(granted, held);
  if (rights.length === 0) return undefined;
  return (
    `the role ${roleId} grants ${rights.map(rightText).join(', ')} ` +
    `beyond the role ${held.id} of the session`
  );
};

// .............................................................................
const rightText = ({ right, condition }: RoleRight): string =>
  condition && condition !== 'none' ? `${right} (${condition})` : right;

// .............................................................................
/** The Unit of a container: the Unit itself or the Unit of the group */
const containerUnit = (
  snapshot: AccessSnapshot,
  type: string,
  id: string,
): string | undefined =>
  type === 'unit'
    ? snapshot.org.hasUnit(id)
      ? id
      : undefined
    : type === 'group'
      ? snapshot.groupUnits.get(id)
      : undefined;

// .............................................................................
const str = (value: unknown): string =>
  typeof value === 'string' ? value : String(value);
