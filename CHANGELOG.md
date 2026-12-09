# Changelog

## Unreleased

- Writes to the rights tables and the org tables, their insert histories
  included, are refused unless `isTrusted` passes the context: a subject
  can no longer write itself a release, a Role Assignment or a membership
  and read objects through it. Reading these tables stays open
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
