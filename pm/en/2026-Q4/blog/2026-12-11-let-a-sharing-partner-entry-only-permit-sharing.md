<!--
@license
Copyright (c) rljson

Use of this source code is governed by terms that can be
found in the LICENSE file in the root of this package.
-->

# Let a sharing partner entry only permit sharing

## Motivation

- A sharing partner entry names two Units: the Owner Unit may share its
  objects with the other Unit
- Until now every such entry was also a standing release: it opened the
  objects of the Owner Unit for the partner by itself, without a single
  release of an object
- Some entries should only be the permission to share; an object then
  reaches the partner only when it is released by hand
- The table config `accessTableCfgs` has to carry that distinction, or the
  flag would be lost on the way into the database

## Strategy

- One new optional column `standing` ("Standing Release") of type boolean
  in the table config of the sharing partner entries
- `false` makes the entry only the permission to share; it opens no object
  by itself
- A missing flag or `true` keeps the behaviour of every entry written so
  far: a standing release as before
- The column is optional on purpose, so existing rows and existing code
  that write entries stay valid without change
- This repo stores and passes on the flag; it does not decide what a
  standing release or a missing flag means

## Table config

- The change is in `src/access-tables.ts`: `accessTableCfgs` got the column
  next to the other columns of the sharing partner entries
- The column has the type boolean and the title "Standing Release"
- Tables created from the config contain the column from now on; rows
  without it stay readable

## Snapshot

- `readAccessSnapshot` reads the sharing partner rows and passes them on to
  the organization
- With the column in the config the row arrives there with its `standing`
  value, so an entry with `standing: false` is ignored for releases
- Nothing else in the snapshot changed; entries with `standing: true` or
  without the flag behave as before
- The access checks of the database need no change: they work on the
  snapshot and see the effect of the flag through the organization

## Tests

- New test in `test/access-snapshot.spec.ts`: "keeps the flag of a sharing
  partner entry that only permits sharing"
- It writes an entry with `standing: false`, reads the snapshot and checks
  that the flag is still on the row handed to the organization
- 92 tests, coverage stays at 100 percent
- The CHANGELOG has an entry for the new column

## Dependency updates

- `@rljson/org` is raised to the version that knows the flag; the new
  version arrives through the release of this repo
- Only an entry with `standing: false` is treated differently there; all
  other entries behave as before

## Open Points

- The default of the flag is decided in the organization package; this repo
  passes on what is stored and sets none of its own
