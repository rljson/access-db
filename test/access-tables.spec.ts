// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { Db } from '@rljson/db';
import { describe, expect, it } from 'vitest';

import { accessTableCfgs, accessTableKeys, tableKeys } from '../src/index.ts';

describe('accessTableCfgs', () => {
  it('returns a config for every table, under its default key', () => {
    const keys = accessTableCfgs().map((cfg) => cfg.key);
    expect(keys.sort()).toEqual(Object.values(accessTableKeys).sort());
  });

  it('makes the tables with an ID head tables', () => {
    const cfgs = accessTableCfgs();
    const heads = cfgs.filter((c) => c.isHead).map((c) => c.key);
    expect(heads.sort()).toEqual(
      [
        'groups',
        'memberships',
        'roleAssignments',
        'roles',
        'shares',
        'sharingAcceptances',
        'sharingPartners',
        'users',
      ].sort(),
    );
    for (const cfg of cfgs.filter((c) => c.isHead)) {
      expect(cfg.columns.map((c) => c.key)).toContain('id');
    }
  });

  it('takes other keys', () => {
    const keys = accessTableCfgs({ roles: 'myRoles' }).map((cfg) => cfg.key);
    expect(keys).toContain('myRoles');
    expect(keys).not.toContain('roles');
  });

  it('gives configs a Db creates tables from', async () => {
    const db = await Db.example();
    for (const cfg of accessTableCfgs()) {
      await db.core.createTableWithInsertHistory(cfg);
    }
    for (const key of Object.values(accessTableKeys)) {
      expect(Object.keys(await db.core.dumpTable(key))).toContain(key);
    }
  });
});

describe('tableKeys', () => {
  it('replaces some of the default keys', () => {
    expect(tableKeys()).toEqual(accessTableKeys);
    expect(tableKeys({ units: 'orgUnits' })).toEqual({
      ...accessTableKeys,
      units: 'orgUnits',
    });
  });
});
