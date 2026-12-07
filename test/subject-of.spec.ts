// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { beforeAll, describe, expect, it } from 'vitest';

import {
  type AccessSnapshot,
  readAccessSnapshot,
  subjectFromContext,
} from '../src/index.ts';

import { createWorld } from './world.ts';

describe('subjectFromContext', () => {
  let snapshot: AccessSnapshot;

  beforeAll(async () => {
    snapshot = await readAccessSnapshot((await createWorld()).io);
  });

  const subject = (context: object) =>
    subjectFromContext(context as never, snapshot);

  it('resolves the short user ID through the users table', () => {
    expect(subject({ user: 1, unit: 'north', role: 'editor' })).toEqual({
      userId: 'ada',
      unitId: 'north',
      roleId: 'editor',
    });
  });

  it('takes a user ID as it is', () => {
    expect(subject({ userId: 'bob', unit: 'south', role: 'r' })).toEqual({
      userId: 'bob',
      unitId: 'south',
      roleId: 'r',
    });
  });

  it('names what is missing or wrong', () => {
    expect(subject({ user: 99, unit: 'north', role: 'r' })).toBe(
      'the short user ID 99 is unknown',
    );
    expect(subject({ userId: '', unit: 'north', role: 'r' })).toBe(
      'the context names no user',
    );
    expect(subject({ unit: 'north', role: 'r' })).toBe(
      'the context names no user',
    );
    expect(subject({ user: 1, role: 'r' })).toBe('the context names no Unit');
    expect(subject({ user: 1, unit: '', role: 'r' })).toBe(
      'the context names no Unit',
    );
    expect(subject({ user: 1, unit: 'north' })).toBe(
      'the context names no role',
    );
    expect(subject({ user: 1, unit: 'north', role: '' })).toBe(
      'the context names no role',
    );
  });

  it('refuses a Unit the user is no member of', () => {
    expect(subject({ user: 1, unit: 'south', role: 'editor' })).toBe(
      'user ada is no member of Unit south',
    );
  });
});
