<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Let sessions with an admin right write the rights

## Motivation

- Since 0.2.0 only a trusted context writes the rights tables and the org
  tables; every session is refused, also one whose subject administers a
  Unit
- Admins therefore could not assign roles, take users into groups or
  release an object by hand, neither online nor offline
- Opening these tables must not let a subject grant itself or others more
  than it holds

## Strategy

- Four tables open to sessions whose subject may write them: Role
  Assignments, groups, memberships and releases
- Roles, Units, Unit infos, sharing partners, acceptances and users stay
  written by trusted contexts only
- Every row is checked with `can()` on an object whose Owner Unit is the
  Unit of the row; the Scope of the subject decides as for any object
- No write grants a role with rights beyond the role of the session:
  `rightsBeyond()` of `@rljson/access-control` compares the two roles

## The check

| Table | Needs |
| --- | --- |
| `roleAssignments` | `roleAssignment.admin` on `scopeUnit`; the role grants nothing beyond the role of the session |
| `groups` | `group.admin` on `unit` |
| `memberships` | `membership.admin` on the Unit of the container; the roles assigned to the Unit or group grant nothing beyond the role of the session |
| `shares` | `<objectType>.share` on the released object; a new release also `Org.mayShare()` from its Owner Unit to a Unit of the receiver |

- A release opens every object of its type and ID, so the check looks up
  all of them: rows whose `id` is the ID and rows without `id` whose hash
  is the ID, in every protected table of the type. The session needs the
  right to share, and `mayShare()`, for the Owner Unit of each. Otherwise a
  row of its own with the ID of a foreign object would lend that object
  its Owner Unit
- A change of a row checks every stored version with the same `id` too, so
  nobody pulls an assignment out of a Scope they do not administer
- A withdrawal (`revoked: true`) needs the same right as the grant; a
  withdrawn release needs no `mayShare()`, so a release stays
  withdrawable after the share rule changed
- A row of an insert history is checked like the row it refers to: it
  makes that row the newest version, and could otherwise bring back a
  withdrawn one
- `AccessSnapshot` carries `groupUnits` and `roleIdsOf()` for the checks of
  memberships and releases

## Tests

- The tests of the rights writes in `test/access-db.spec.ts` were
  rewritten: an admin assigns, changes and withdraws roles, creates
  groups, adds members and releases objects; refusals for a missing admin
  right, a Scope outside, a role beyond the session, an unknown role,
  container or object, a forbidden receiver and insert history rows
- 88 tests, coverage stays at 100 percent

## Result

- An admin works on the rights of its Scope in a session, offline too,
  and cannot hand out more than its own role holds
- The README lists the rules in the new section Rights writes and under
  Limitations

## Open Points

- Roles, Units and sharing partners are still written by trusted contexts
  only
- A release to a user passes when one of the Units of the user may
  receive it
- Each release looks up its object; many releases in one write read the
  table once per object
