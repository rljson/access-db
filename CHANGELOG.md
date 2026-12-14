# Changelog

## Unreleased

- Add the column `standing` to the table of sharing partner entries: `false`
  makes an entry only the permission to share, so it opens no object by
  itself

- A session writes Role Assignments, groups, memberships and releases,
  their insert histories included, when its subject may:
  `roleAssignment.admin`, `group.admin` or `membership.admin` on the Unit
  of the row, `<objectType>.share` on a released object and, for a new
  release, `mayShare()` from its Owner Unit to a Unit of the receiver
- No write grants a role with rights beyond the role of the session, neither
  in a Role Assignment nor through the roles of the Unit or group a
  membership adds a user to (`rightsBeyond()` of `@rljson/access-control`)
- A change of a row checks every stored version with the same `id` too; a
  withdrawal (`revoked: true`) needs the same right as the grant; a row of an
  insert history is checked like the row it refers to
- A release needs the right to share, and for a grant `mayShare()`, for
  every object it opens: all rows of the type whose `id`, or whose hash if
  they have no `id`, is the released ID
- Roles, Units, Unit infos, sharing partners, acceptances and users stay
  written by trusted contexts only
- `AccessSnapshot` carries `groupUnits` and `roleIdsOf()`

## 0.2.0

- Writes to the rights tables and the org tables, their insert histories
  included, are refused unless `isTrusted` passes the context: a subject
  can no longer write itself a release, a Role Assignment or a membership
  and read objects through it. Reading these tables stays open

## 0.1.0

- `AccessDb` hooks `can()` of `@rljson/access-control` into the event model
  of `@rljson/db`: reads of a protected table keep only the rows whose
  object the subject may read; writes are refused with the reason of
  `can()`; contexts passed by `isTrusted` are not checked
- `ProtectedTable` names the object type of a table and how to find the ID
  and the Owner Unit of a row; rows of the same object are checked once per
  read or write, so parts that name their parent are checked at the parent
- The Owner Unit of an object never changes: a write that names another
  Owner Unit than the stored row of the same ID is refused
- `subjectFromContext` builds the subject from the context: `user` (short
  user ID) or `userId`, `unit` and `role`; the user must be a member of the
  Unit
- `accessTableCfgs()` gives the table configs of the rights tables and the
  org tables; `readAccessSnapshot()` reads them into `AccessData` and `Org`,
  ordered by the insert history; `AccessDb` reads them again after they
  changed
- `unitTreeNodes()` builds the nodes of a Unit Tree for `Db.insertTrees()`
- `AccessDb.decide()` decides about a single row
- A performance test measures reads and a bulk write with and without the
  check
