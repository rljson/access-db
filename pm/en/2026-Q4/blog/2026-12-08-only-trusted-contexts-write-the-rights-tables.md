<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Only trusted contexts write the rights tables

## Motivation

- `AccessDb` checked only the tables named in `options.tables`. The rights
  tables and the org tables of `accessTableCfgs()` passed unchecked
- A session could therefore write itself a link release into `shares` or a
  Role Assignment with a wide Scope into `roleAssignments`, and read or
  change objects of other Units right after
- The check of the objects is only as strong as the rights data it reads;
  that data must not be writable by the subjects it judges

## Strategy

- Writes to the rights tables and the org tables are refused unless
  `isTrusted` passes the context, e.g. a sync service or the setup
- The refusal does not depend on the subject: a session with or without
  a subject is refused the same way
- Reading these tables stays open; sessions need them, e.g. to show who
  holds which role
- Checking such writes by the rights of the subject (an admin right for a
  Scope, `share` for a release) is a later step; refusing all sessions is
  the safe default until then

## The check

- The constructor collects the keys of `tableKeys(options.tableKeys)` and
  their insert histories (`<key>InsertHistory`) once
- A write that touches one of them is refused before any object is
  checked: `table <key>: only a trusted context writes the rights and the
  organization`
- Replaced table keys count: with `tableKeys: { shares: 'releases' }` the
  table `releases` is closed, `shares` is an ordinary table again
- `createOrExtendTable` writes no rows and still passes, as before
- The hook that marks the rights data as outdated after a write is
  unchanged; trusted writes still refresh the snapshot

## Tests

- Seven new tests in `test/access-db.spec.ts`: a session releases itself
  an object, a session assigns itself a role, every table and its insert
  history, a context without a subject, replaced table keys, a trusted
  context, and a session that reads `shares`
- Five of them fail without the change; the session then reads the
  released object
- 66 tests, coverage stays at 100 percent

## Result

- A subject no longer grants itself rights through the database; what it
  may read and write follows only from rights a trusted context wrote
- The README lists the rule under Limitations and in the table of hooks

## Open Points

- Writes of rights by a subject that may grant them: `<type>.admin` with a
  Scope over the Unit of the row, `share` and the sharing rules of the org
  for a release, and no grant beyond the rights of the granting role
- `createOrExtendTable` of the rights tables is not checked
