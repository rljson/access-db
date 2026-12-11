// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import type { JsonValueType } from '@rljson/json';
import {
  type ColumnCfg,
  createTreesTableCfg,
  createUsersTableCfg,
  type TableCfg,
} from '@rljson/rljson';

// #############################################################################
/** The keys of the tables the rights data and the organization are read from */
export interface AccessTableKeys {
  /** Roles: a named set of rights (`RoleRow`) */
  readonly roles: string;

  /** Role Assignments: Principal × role × Scope (`RoleAssignmentRow`) */
  readonly roleAssignments: string;

  /** Releases of single objects (`ShareRow`) */
  readonly shares: string;

  /** The Unit Tree, a trees table; the node ID is the Unit ID */
  readonly units: string;

  /** The typed data of Units (`UnitInfo`), referenced by `meta.unitInfoRef` */
  readonly unitInfos: string;

  /** Groups of users (`GroupRow`) */
  readonly groups: string;

  /** Memberships of users in Units and groups (`MembershipRow`) */
  readonly memberships: string;

  /** Standing releases between Units (`SharingPartnerRow`) */
  readonly sharingPartners: string;

  /** Acceptances of copies from other Tenants (`SharingAcceptanceRow`) */
  readonly sharingAcceptances: string;

  /** The user directory: user ID and short user ID */
  readonly users: string;
}

// .............................................................................
/** The default table keys */
export const accessTableKeys: AccessTableKeys = {
  roles: 'roles',
  roleAssignments: 'roleAssignments',
  shares: 'shares',
  units: 'units',
  unitInfos: 'unitInfos',
  groups: 'groups',
  memberships: 'memberships',
  sharingPartners: 'sharingPartners',
  sharingAcceptances: 'sharingAcceptances',
  users: 'users',
};

// .............................................................................
/**
 * Returns the default table keys with some of them replaced
 * @param keys - The keys to replace
 */
export const tableKeys = (
  keys: Partial<AccessTableKeys> = {},
): AccessTableKeys => ({
  ...accessTableKeys,
  ...keys,
});

// .............................................................................
const column = (
  key: string,
  type: JsonValueType,
  title: string,
): ColumnCfg => ({
  key,
  type,
  titleLong: title,
  titleShort: title,
});

const hashColumn = column('_hash', 'string', 'Hash');
const idColumn = column('id', 'string', 'ID');
const revokedColumn = column('revoked', 'boolean', 'Revoked');

// .............................................................................
const headTable = (key: string, columns: ColumnCfg[]): TableCfg => ({
  key,
  type: 'components',
  columns: [hashColumn, idColumn, ...columns],
  isHead: true,
  isRoot: true,
  isShared: false,
});

// .............................................................................
const principalColumns = [
  column('principalType', 'string', 'Principal Type'),
  column('principalId', 'string', 'Principal ID'),
];

const releaseColumns = [
  column('objectType', 'string', 'Object Type'),
  column('access', 'string', 'Access'),
  column('mode', 'string', 'Mode'),
];

// .............................................................................
/**
 * Returns the table configs of the rights tables and the org tables.
 *
 * Every table except the Unit Tree and the Unit infos is a head table: its
 * rows carry an `id`, and a newer row of the same `id` replaces an older
 * one, e.g. to withdraw it with `revoked: true`.
 * @param keys - Table keys to replace
 */
export const accessTableCfgs = (
  keys: Partial<AccessTableKeys> = {},
): TableCfg[] => {
  const k = tableKeys(keys);
  return [
    headTable(k.roles, [
      column('name', 'string', 'Name'),
      column('rights', 'jsonArray', 'Rights'),
    ]),
    headTable(k.roleAssignments, [
      ...principalColumns,
      column('roleId', 'string', 'Role ID'),
      column('scopeUnit', 'string', 'Scope Unit'),
      revokedColumn,
    ]),
    headTable(k.shares, [
      column('objectType', 'string', 'Object Type'),
      column('objectId', 'string', 'Object ID'),
      ...principalColumns,
      column('access', 'string', 'Access'),
      column('mode', 'string', 'Mode'),
      revokedColumn,
    ]),
    createTreesTableCfg(k.units),
    {
      key: k.unitInfos,
      type: 'components',
      columns: [
        hashColumn,
        column('alias', 'string', 'Alias'),
        column('category', 'string', 'Category'),
        column('function', 'string', 'Function'),
        column('address', 'string', 'Address'),
      ],
      isHead: false,
      isRoot: false,
      isShared: true,
    },
    headTable(k.groups, [
      column('name', 'string', 'Name'),
      column('unit', 'string', 'Unit'),
    ]),
    headTable(k.memberships, [
      column('userId', 'string', 'User ID'),
      column('containerType', 'string', 'Container Type'),
      column('containerId', 'string', 'Container ID'),
      revokedColumn,
    ]),
    headTable(k.sharingPartners, [
      column('fromUnit', 'string', 'From Unit'),
      column('fromSelector', 'json', 'From Selector'),
      column('toUnit', 'string', 'To Unit'),
      column('toSelector', 'json', 'To Selector'),
      ...releaseColumns,
      column('standing', 'boolean', 'Standing Release'),
      revokedColumn,
    ]),
    headTable(k.sharingAcceptances, [
      column('fromUnit', 'string', 'From Unit'),
      column('toUnit', 'string', 'To Unit'),
      column('objectType', 'string', 'Object Type'),
      revokedColumn,
    ]),
    createUsersTableCfg(k.users),
  ];
};
