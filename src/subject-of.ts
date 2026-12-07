// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import type { Subject } from '@rljson/access-control';
import type { DbEventContext } from '@rljson/db';

import type { AccessSnapshot } from './access-snapshot.ts';

// #############################################################################
/**
 * Builds the subject of `can()` from the context of a read or write. Returns
 * the subject, or a sentence that says why there is none; the read or write
 * is then refused with it.
 */
export type SubjectOf = (
  context: DbEventContext,
  snapshot: AccessSnapshot,
) => Subject | string;

// .............................................................................
/**
 * Builds the subject from the keys of the context:
 *
 * - `user`: the short user ID, as the history context of `@rljson/rljson`
 *   names it; it is resolved through the users table. Or `userId`: the user
 *   ID itself.
 * - `unit`: the Unit the user works in for this session; the user must be a
 *   member of it.
 * - `role`: the role the user chose for this session.
 * @param context - The context of the read or write
 * @param snapshot - The rights data and the organization
 */
export const subjectFromContext: SubjectOf = (context, snapshot) => {
  const { user, userId: givenUserId, unit, role } = context;

  let userId: string | undefined;
  if (typeof givenUserId === 'string' && givenUserId) {
    userId = givenUserId;
  } else if (typeof user === 'number') {
    userId = snapshot.userIds.get(user);
    if (!userId) return `the short user ID ${user} is unknown`;
  } else {
    return 'the context names no user';
  }

  if (typeof unit !== 'string' || !unit) {
    return 'the context names no Unit';
  }
  if (typeof role !== 'string' || !role) {
    return 'the context names no role';
  }
  if (!snapshot.org.unitsOf(userId).includes(unit)) {
    return `user ${userId} is no member of Unit ${unit}`;
  }

  return { userId, unitId: unit, roleId: role };
};
