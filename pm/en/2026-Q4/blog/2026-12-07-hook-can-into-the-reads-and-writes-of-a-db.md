<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Hook can() into the reads and writes of a Db

## Motivation

- `@rljson/access-control` decides with `can()` who may do what;
  `@rljson/org` answers its questions about Units and Tenants. Both take
  plain rows and know no database
- `@rljson/db` runs hooks before every read and write, but knows no access
  logic
- This package joins the three, so that every node, online or offline,
  filters reads and refuses writes the same way, while `db`,
  `access-control` and `org` stay usable on their own

## Strategy

- One class, `AccessDb`, registers hooks in the `DbEvents` of a Db; nothing
  in `db`, `access-control` or `org` changed
- The subject comes from the context of the read or write, never from the
  data that is asked for
- The rights data and the organization are Rljson tables; the package
  gives their table configs and reads them into `AccessData` and `Org`
- Every object is checked once per operation, so a large write of parts of
  one object costs one call of `can()`
- A performance test measures what the check adds to reads and writes

## The hooks

- Before a read: a protected table gets a filter that keeps a row when
  `can(subject, '<objectType>.read', object)` allows it; a dump is
  filtered table by table; other tables pass
- Before a write: refused with `<objectType> <id>: <reason of can()>` at
  the first object `<objectType>.write` refuses; `Db` raises
  `DbHookRefusedError`
- After a write to a rights or org table: the rights data is marked as
  outdated and read again by the next check
- `isTrusted` lets a context pass unchecked, e.g. the setup that writes
  the first rights; `decide()` answers for a single row; `detach()`
  removes the hooks

## Objects and subjects

- `ProtectedTable` names the object type of a table; the object ID is the
  column `id`, else the hash of the row (computed when a new row has none
  yet); the Owner Unit comes from `ownerUnitOf(row)` or the options
- The Owner Unit of an object never changes: before a write, the stored
  rows of the written IDs are looked up, and a version naming another
  Owner Unit is refused
- A table of parts names the type and ID of its parent in `objectIdOf`:
  1,000 or 30,000 parts of one object are checked once, at the parent
- `subjectFromContext` reads the short user ID `user` of the history
  context, resolved through the users table, or `userId`; plus `unit` and
  `role`. The user must be a member of the Unit, otherwise any Unit could
  be claimed

## The rights data

- `accessTableCfgs()` gives the configs of `roles`, `roleAssignments`,
  `shares`, `units` (trees), `unitInfos`, `groups`, `memberships`,
  `sharingPartners`, `sharingAcceptances` and `users`
- `readAccessSnapshot()` orders the rows of every ID by their newest
  insert in the insert history, so a withdrawing row replaces the one it
  withdraws, the same on every node
- The Unit Tree of every Tenant comes from the newest insert of its Root
  Unit node; `unitTreeNodes()` builds the nodes for `Db.insertTrees()`
- The snapshot carries a `ref` over the table hashes, noted in every
  decision

## Measurement

- 2,111 Units, 20,001 users and role assignments, 10,000 releases, 20,000
  objects, `IoMem`, Node 22
- A read costs 4–7 µs more, plus about one `can()` call (2.3–2.5 µs) per
  object it returns or drops: 20,000 rows take 52–57 ms instead of 6 ms
- A write of 30,000 parts of one object costs nothing measurable extra
- Reading the rights data again after a change takes 345–455 ms

## Open Points

- Rebuilding the snapshot after every rights change is the expensive part;
  updating it row by row would help when imports change many rights rows
- Writes are checked with `write`; `create` is not told apart yet
- Table creation and the insert history of protected tables are not
  checked
- The conditions `creator` and `sameGroup` need an `EditHistory` passed in;
  the package builds none yet
