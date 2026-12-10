<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# @rljson/access-db

[![CI](https://github.com/rljson/access-db/actions/workflows/quick_check.yaml/badge.svg)](https://github.com/rljson/access-db/actions/workflows/quick_check.yaml)
[![npm](https://img.shields.io/npm/v/@rljson/access-db.svg)](https://www.npmjs.com/package/@rljson/access-db)

Hooks the access check of @rljson/access-control into the event model of @rljson/db

## Motivation

`@rljson/access-control` decides with `can()` who may do what, and
`@rljson/org` answers its questions about Units and Tenants. Both take plain
rows and know no database; `@rljson/db` runs hooks before every read and
write and knows no access logic. This package joins the three, so that
every node, online or offline, filters and refuses the same way.

- Reads of a protected table keep only the rows whose object the subject
  may read
- Writes to a protected table are refused with the reason of `can()`
- The subject comes from the context of the read or write, e.g. the
  session of the signed-in user, never from the data that is asked for
- The rights data and the organization are rows of Rljson tables; the
  package gives their table configs, reads them and reads them again when
  they change

## Installation

```bash
pnpm add @rljson/access-db
```

## Usage

```ts
import { AccessDb, accessTableCfgs, unitTreeNodes } from '@rljson/access-db';
import { Db, DbHookRefusedError } from '@rljson/db';
import { IoMem } from '@rljson/io';
import type { Json } from '@rljson/json';
import { Route, type TableCfg } from '@rljson/rljson';

// An Io with the rights tables, the org tables and a table of documents
const io = new IoMem();
await io.init();

const documents: TableCfg = {
  key: 'documents',
  type: 'components',
  columns: ['_hash', 'id', 'unit'].map((key) => ({
    key,
    type: 'string',
    titleLong: key,
    titleShort: key,
  })),
  isHead: true,
  isRoot: true,
  isShared: false,
};

// The setup writes the first rows; the access check will trust it
const setup = { type: 'service', service: 'setup', user: 1 };
const db = new Db(io, { context: setup });
for (const cfg of [...accessTableCfgs(), documents]) {
  await db.core.createTableWithInsertHistory(cfg);
}

const insert = (table: string, row: Json) =>
  db.insert(Route.fromFlat(`/${table}`), {
    [table]: { _type: 'components', _data: [row] },
  });

await db.insertTrees(
  'units',
  unitTreeNodes([
    { id: 'company' },
    { id: 'north', parent: 'company' },
    { id: 'south', parent: 'company' },
  ]),
);
await insert('users', { id: 'ada', shortId: 2, displayName: 'Ada' });
await insert('memberships', {
  id: 'm-1',
  userId: 'ada',
  containerType: 'unit',
  containerId: 'north',
});
await insert('roles', {
  id: 'editor',
  rights: [{ right: 'document.read' }, { right: 'document.write' }],
});
await insert('roleAssignments', {
  id: 'ra-1',
  principalType: 'user',
  principalId: 'ada',
  roleId: 'editor',
  scopeUnit: 'north',
});
await insert('documents', { id: 'd-1', unit: 'north' });
await insert('documents', { id: 'd-2', unit: 'south' });

// Hook the access check into the event model of the Db
new AccessDb({
  events: db.events,
  io,
  tables: {
    documents: { objectType: 'document', ownerUnitOf: (row) => `${row.unit}` },
  },
  isTrusted: (context) => context.service === 'setup',
});

// Ada's session: her short user ID, her Unit and her role
const ada = db.ioFor({ user: 2, unit: 'north', role: 'editor' });

const read = await ada.readRows({ table: 'documents', where: {} });
console.log(read.documents._data.map((row) => row.id));

const change = { _type: 'components', _data: [{ id: 'd-2', unit: 'south' }] };
await ada
  .write({ data: { documents: change } as never })
  .catch((e: DbHookRefusedError) => console.log(e.reason));
```

It prints:

```text
[ 'd-1' ]
document d-2: role editor holds document.write, but no Scope contains the Owner Unit south, and no release names the subject
```

## Limitations

- Only the protected tables named in the options are checked; every other
  table passes, also the insert history of a protected table
- Roles, Units, Unit infos, sharing partners, acceptances and users, their
  insert histories included, are written only by a context `isTrusted`
  passes, e.g. a sync service. Role Assignments, groups, memberships and
  releases are written by a session whose subject holds the admin right or
  the right to share (see [Rights writes](#rights-writes)). Sessions read
  all of them unchecked
- A release to a user needs `mayShare()` for at least one Unit the user is
  a member of
- A release of an object that is no longer stored cannot be checked, so
  only a trusted context withdraws it
- Writes are checked with the verb `write`; creating a table
  (`createOrExtendTable`) is not checked
- The Owner Unit of an object never changes; a write that names another
  one is refused (not checked for tables that name a parent)
- A context without a subject is refused, unless `isTrusted` lets it pass;
  the subject must be a member of the Unit it names
- After a write to the rights tables or the org tables, the next check
  reads them all again (see [Performance](#performance)); writes past the
  event model need `refresh()`
- For every ID the row with the newest insert in the insert history counts;
  two versions inserted in the same millisecond are ordered by their time ID
- The conditions `creator` and `sameGroup` of `can()` need an
  `EditHistory`, State rules a `WorkflowGuard`; both are passed in, this
  package builds neither

## Documentation

- [Code guide](doc/en/guides/code-guide-typescript.md)
- [Test guide](doc/en/guides/test-guide-typescript.md)
- [Development guide](doc/en/guides/develop-guide.md)
- The example world of the tests: [test/world.ts](test/world.ts)

## How it works

`new AccessDb(options)` registers three things in the `DbEvents` of
`options.events`:

| Event | What happens |
| --- | --- |
| before read | trusted context: pass; table not protected: pass; else build the subject and return a filter that keeps a row when `can(subject, '<objectType>.read', object)` allows it |
| before write | trusted context: pass; roles, Units, Unit infos, sharing partners, acceptances, users or their insert history written: refuse with `table <key>: only a trusted context writes the roles, …`; Role Assignments, groups, memberships, releases or their insert history written: refuse at the first row the [rights writes](#rights-writes) refuse; no protected table written: pass; else refuse with `<objectType> <id>: <reason>` at the first object `can(subject, '<objectType>.write', object)` refuses |
| after write | a write to a rights table, an org table or their insert history marks the rights data as outdated |

**Objects.** A `ProtectedTable` names the object type of its rows. The
object ID is the column `id`, else the hash of the row; the Owner Unit is
`ownerUnitOf(row)` or `ownerUnit` of the options. A table of parts names
the type and ID of its parent: `can()` then runs once per object and
operation, so a bulk write of 30,000 parts of one object is checked once
at the parent.

**Owner Unit.** The Owner Unit of an object never changes. Before a write,
the stored rows of the written IDs are looked up, and a version that names
another Owner Unit than the stored one is refused. Tables that name a
parent in `objectIdOf` are not checked for this.

**Rights writes.** A session writes these rights tables and org tables
when its subject may; the action is checked with `can()` on an object
whose Owner Unit is the Unit of the row:

| Table | Needs |
| --- | --- |
| `roleAssignments` | `roleAssignment.admin` on `scopeUnit`; the role grants nothing beyond the role of the session |
| `groups` | `group.admin` on `unit` |
| `memberships` | `membership.admin` on the container Unit (the Unit, or the Unit of the group); the roles assigned to the container grant nothing beyond the role of the session |
| `shares` | `<objectType>.share` on every object the release opens; a new release also needs `Org.mayShare()` from the Owner Unit of each of them to the Unit of the receiver (a Unit, the Unit of a group, one of the Units of a user) |

A right without a condition covers the same right with `creator` or
`sameGroup` (`rightsBeyond()`). Every stored version with the same `id` is
checked too, so a change needs the right on what it replaces; a withdrawal
(`revoked: true`) needs the same right as the grant, but no `mayShare()`.
A row of an insert history is checked like the row it refers to, since it
makes that row the newest version.

A release opens every object `can()` names by its type and ID: the rows
whose `id` is the ID and the rows without `id` whose hash is the ID, in all
protected tables of the type except tables of parts. The check looks them
all up, so a row of the session that takes the ID of another object does
not lend that object its Owner Unit.

**Subject.** `subjectFromContext` reads `user` (the short user ID of the
history context, resolved through the users table) or `userId`, `unit` and
`role` from the context. `subjectOf` replaces it.

**Rights data.** `readAccessSnapshot()` reads the tables of
`accessTableCfgs()`: `roles`, `roleAssignments`, `shares` for
`AccessData`; the trees table `units` with `unitInfos`, `groups`,
`memberships`, `sharingPartners` and `sharingAcceptances` for `Org`; and
`users`. Rows are ordered by the insert history, so for every ID the newest
row counts. The Unit Tree of a Tenant is read from the newest insert of its
Root Unit node; `unitTreeNodes()` builds the nodes for `Db.insertTrees()`.
The snapshot carries a `ref` over the hashes of the tables, which every
decision notes.

### API

| Export | What it is |
| --- | --- |
| `AccessDb` | registers the hooks; `snapshot()`, `refresh()`, `decide(context, verb, table, row)`, `detach()`, `AccessDb.example()` |
| `AccessDbOptions` | `events`, `io`, `tables`, `ownerUnit`, `tableKeys`, `subjectOf`, `isTrusted`, `online`, `now`, `history`, `workflow`, `lock`, `priority`, `name` |
| `ProtectedTable` | `objectType`, `objectIdOf`, `ownerUnitOf` of a protected table |
| `subjectFromContext`, `SubjectOf` | the default subject of a context, and the type of a replacement |
| `accessTableCfgs`, `accessTableKeys`, `tableKeys`, `AccessTableKeys` | the table configs and keys of the rights and org tables |
| `readAccessSnapshot`, `AccessSnapshot`, `historyKey`, `refColumn` | reads the rights data, the Unit of every group and the roles of every Principal; the insert history table and its ref column of a table |
| `unitTreeNodes` | the tree nodes of Units for `Db.insertTrees()` |

### Performance

[test/access-db-performance.spec.ts](test/access-db-performance.spec.ts)
measures a Tenant of 2,111 Units, 20,001 users and role assignments, 10,000
releases and 20,000 objects. On a developer notebook (Node 22):

| Operation | Without the check | With the check |
| --- | --- | --- |
| read of one row of a small table | 4–5 µs | 9–12 µs |
| read of 20,000 rows, each its own object | 6 ms | 52–57 ms (+2.3–2.5 µs per row) |
| bulk write of 30,000 parts of one object | 117 ms | 112–117 ms |
| reading the rights data again after a change | — | 345–455 ms |

## Status

Before 1.0 — the API may change between minor versions.

## Contributing

Follow the [development guide](doc/en/guides/develop-guide.md) and the
[rljson guide](doc/en/guides/rljson-guide.md).

## License

MIT — see [LICENSE](LICENSE).
