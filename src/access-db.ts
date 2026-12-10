// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import {
  type AccessContext,
  type AccessObject,
  can,
  type Decision,
  type EditHistory,
  type Guard,
  type Subject,
  type WorkflowGuard,
} from '@rljson/access-control';
import {
  type DbEventContext,
  DbEvents,
  type DbHookDecision,
  type DbReadEvent,
  type DbWriteEvent,
} from '@rljson/db';
import { hsh } from '@rljson/hash';
import { type Io, IoMem } from '@rljson/io';
import type { Json } from '@rljson/json';
import type { Rljson } from '@rljson/rljson';

import {
  type AccessSnapshot,
  historyKey,
  readAccessSnapshot,
} from './access-snapshot.ts';
import { type AccessTableKeys, tableKeys } from './access-tables.ts';
import {
  accessTableOf,
  checkRightsWrite,
  isSessionWritable,
} from './rights-writes.ts';
import { subjectFromContext, type SubjectOf } from './subject-of.ts';

// #############################################################################
/** A table whose rows are objects `can()` decides about */
export interface ProtectedTable {
  /** The object type of the rows, e.g. `document` */
  readonly objectType: string;

  /**
   * The ID of the object a row belongs to. Default: the column `id`, else
   * the hash of the row.
   *
   * Rows of the same object are checked once per read or write. A table of
   * parts, e.g. the lines of a document, names the object type and the ID
   * of the parent here: a write of many parts is then checked once at the
   * parent.
   */
  readonly objectIdOf?: (row: Json) => string | undefined;

  /**
   * The Owner Unit of a row. Default: `ownerUnit` of the options.
   *
   * The Owner Unit of an object never changes: a write of a row with a
   * string `id` is refused when a stored row with the same `id` names
   * another Owner Unit. Tables with `objectIdOf` are not checked this way.
   */
  readonly ownerUnitOf?: (row: Json) => string | undefined;
}

// #############################################################################
/** Options of {@link AccessDb} */
export interface AccessDbOptions {
  /** The event model the access check is hooked into */
  readonly events: DbEvents;

  /**
   * The Io the rights tables and the org tables are read from. Its reads
   * must not pass the access check, e.g. the Io a `Db` was created with.
   */
  readonly io: Io;

  /**
   * The protected tables by their keys. Other tables are not checked,
   * except the rights tables and the org tables, see {@link AccessDb}.
   */
  readonly tables: Readonly<Record<string, ProtectedTable>>;

  /** The Owner Unit of the rows of the protected tables, if all share one */
  readonly ownerUnit?: string;

  /** Table keys of the rights tables and org tables to replace */
  readonly tableKeys?: Partial<AccessTableKeys>;

  /** Builds the subject from the context. Default: {@link subjectFromContext} */
  readonly subjectOf?: SubjectOf;

  /**
   * Returns true for a context whose reads and writes are not checked, e.g.
   * the setup that writes the first rights. Only such a context writes the
   * roles, the Units, the Unit infos, the sharing partners, the acceptances
   * and the users. Default: none.
   */
  readonly isTrusted?: (context: DbEventContext) => boolean;

  /** Whether the node is connected to its hub. Default: always. */
  readonly online?: () => boolean;

  /** The time of a decision. Default: `Date.now`. */
  readonly now?: () => number;

  /** The edit history for the conditions `creator` and `sameGroup` */
  readonly history?: EditHistory;

  /** The State checks of a workflow */
  readonly workflow?: WorkflowGuard;

  /** The lock check. Default: the placeholder of `can()`. */
  readonly lock?: Guard;

  /** The priority of the hooks. Default 100: before most other hooks. */
  readonly priority?: number;

  /** The name of the hooks in errors. Default `access`. */
  readonly name?: string;
}

// #############################################################################
/**
 * Hooks `can()` into the event model of `@rljson/db`:
 *
 * - **Reads** of a protected table keep only the rows whose object the
 *   subject may read (`<objectType>.read`).
 * - **Writes** to a protected table are refused with the reason of `can()`
 *   as soon as the subject may not write one of the objects
 *   (`<objectType>.write`).
 * - **Writes** to the Role Assignments, groups, memberships and releases,
 *   their insert histories included, need an admin right or the right to
 *   share, see {@link checkRightsWrite}: `roleAssignment.admin`,
 *   `group.admin` and `membership.admin` on the Unit of the row,
 *   `<objectType>.share` on a released object and `mayShare()` for its
 *   receiver. No write grants a role with rights beyond the role of the
 *   session, neither directly nor through the roles of a Unit or group.
 * - **Writes** to the other rights tables and org tables, their insert
 *   histories included, are refused unless `isTrusted` passes the context:
 *   roles, Units, Unit infos, sharing partners, acceptances and users.
 *   Reading them stays open.
 * - The subject comes from the context of the read or write, see
 *   {@link SubjectOf}. Without a subject the read or write is refused.
 * - The rights data and the organization are read from their tables once
 *   and read again after these tables changed.
 */
export class AccessDb {
  /**
   * Registers the hooks
   * @param options - See {@link AccessDbOptions}
   */
  constructor(options: AccessDbOptions) {
    this.events = options.events;
    this.io = options.io;
    this._options = options;
    this._keys = tableKeys(options.tableKeys);
    this._subjectOf = options.subjectOf ?? subjectFromContext;

    const name = options.name ?? 'access';
    const priority = options.priority ?? 100;
    const watched = Object.values(this._keys).flatMap((k) => [
      k,
      historyKey(k),
    ]);

    this._removers = [
      this.events.beforeRead((e) => this._beforeRead(e), { name, priority }),
      this.events.beforeWrite((e) => this._beforeWrite(e), { name, priority }),
      this.events.afterWrite(() => this.refresh(), { name, tables: watched }),
    ];
  }

  // ...........................................................................
  /**
   * An access check on an empty in-memory Io, protecting the table
   * `documents` of the Unit `unit-a`
   * @param options - The options to replace
   */
  static async example(
    options: Partial<AccessDbOptions> = {},
  ): Promise<AccessDb> {
    const io = options.io ?? new IoMem();
    await io.init();
    await io.isReady();
    return new AccessDb({
      events: new DbEvents(),
      io,
      tables: { documents: { objectType: 'document' } },
      ownerUnit: 'unit-a',
      ...options,
    });
  }

  /** The event model the access check is hooked into */
  readonly events: DbEvents;

  /** The Io the rights tables and the org tables are read from */
  readonly io: Io;

  // ...........................................................................
  /**
   * Returns the rights data and the organization, read again if their
   * tables changed since the last read
   */
  async snapshot(): Promise<AccessSnapshot> {
    for (;;) {
      const version = this._version;
      if (this._current?.version !== version) {
        const snapshot = readAccessSnapshot(this.io, this._keys);
        this._current = { version, snapshot };
        snapshot.catch(() => {
          if (this._current?.snapshot === snapshot) this._current = undefined;
        });
      }

      const snapshot = await this._current.snapshot;
      if (this._version === version) return snapshot;
    }
  }

  // ...........................................................................
  /**
   * Marks the rights data as outdated, so that the next check reads it
   * again. Writes through the event model do this on their own; call it
   * after writing the rights tables past it.
   */
  refresh(): void {
    this._version++;
  }

  // ...........................................................................
  /**
   * Decides whether the subject of a context may perform an action on the
   * object of a row
   * @param context - The context of the read or write
   * @param verb - The verb of the action, e.g. `read`
   * @param table - The protected table of the row
   * @param row - The row
   * @returns The decision; refused when the table is not protected
   */
  async decide(
    context: DbEventContext,
    verb: string,
    table: string,
    row: Json,
  ): Promise<Decision> {
    const snapshot = await this.snapshot();
    const subject = this._subjectOf(context, snapshot);
    if (typeof subject === 'string') return noSubject(subject, snapshot);
    const spec = this._spec(table);
    if (!spec) {
      return refusal('table', `the table ${table} is not protected`, snapshot);
    }
    return this._decider(subject, verb, snapshot)(row, spec).decision;
  }

  // ...........................................................................
  /** Removes the hooks again */
  detach(): void {
    for (const remove of this._removers) remove();
  }

  // ######################
  // Private
  // ######################

  private readonly _options: AccessDbOptions;
  private readonly _keys: AccessTableKeys;
  private readonly _subjectOf: SubjectOf;
  private readonly _removers: (() => void)[];
  private _version = 0;
  private _current?: {
    readonly version: number;
    readonly snapshot: Promise<AccessSnapshot>;
  };

  // ...........................................................................
  private async _beforeRead(event: DbReadEvent): Promise<DbHookDecision> {
    if (this._options.isTrusted?.(event.context)) return;
    if (event.table !== undefined && !this._spec(event.table)) {
      return;
    }

    const snapshot = await this.snapshot();
    const subject = this._subjectOf(event.context, snapshot);
    if (typeof subject === 'string') return { refuse: subject };

    const decide = this._decider(subject, 'read', snapshot);
    return {
      filter: (row, table) => {
        const spec = this._spec(table);
        return !spec || decide(row, spec).decision.allowed;
      },
    };
  }

  // ...........................................................................
  private async _beforeWrite(event: DbWriteEvent): Promise<DbHookDecision> {
    if (this._options.isTrusted?.(event.context)) return;

    // Creating a table writes no rows
    if (event.operation !== 'write') return;

    const data = event.data as unknown as Record<string, { _data: Json[] }>;
    const refusal = await this._rightsWriteRefusal(event, data);
    if (refusal) return { refuse: refusal };

    const writes = event.tables.flatMap((table) => {
      const spec = this._spec(table);
      return spec ? [{ spec, table, rows: data[table]._data }] : [];
    });
    if (writes.length === 0) return;

    const snapshot = await this.snapshot();
    const subject = this._subjectOf(event.context, snapshot);
    if (typeof subject === 'string') return { refuse: subject };

    const decide = this._decider(subject, 'write', snapshot);
    for (const { spec, rows } of writes) {
      for (const row of rows) {
        const { object, decision } = decide(row, spec);
        if (!decision.allowed) {
          return {
            refuse: `${object.type} ${object.id}: ${decision.reason}`,
          };
        }
      }
    }

    for (const { spec, table, rows } of writes) {
      const move = await this._ownerUnitMove(table, spec, rows);
      if (move) return { refuse: move };
    }
  }

  // ...........................................................................
  /**
   * Returns why a write to the rights tables and org tables is refused, or
   * undefined when it passes or writes none of them
   */
  private async _rightsWriteRefusal(
    event: DbWriteEvent,
    data: Record<string, { _data: Json[] }>,
  ): Promise<string | undefined> {
    const writes = event.tables.flatMap((table) => {
      const of = accessTableOf(this._keys, table);
      return of ? [{ table, ...of }] : [];
    });
    if (writes.length === 0) return;

    const trustedOnly = writes.find((w) => !isSessionWritable(w.name));
    if (trustedOnly) {
      return (
        `table ${trustedOnly.table}: only a trusted context writes the ` +
        'roles, the Units, the Unit infos, the sharing partners, the ' +
        'acceptances and the users'
      );
    }

    const snapshot = await this.snapshot();
    const subject = this._subjectOf(event.context, snapshot);
    if (typeof subject === 'string') return subject;
    const ctx = this._context(snapshot);

    for (const { table, name, history } of writes) {
      const refusal = await checkRightsWrite(
        {
          keys: this._keys,
          snapshot,
          subject,
          can: (action, object) => can(subject, action, object, ctx),
          storedRows: (t, column, values) =>
            this._storedRows(t, column, values),
          ownerUnitsOf: (type, id) => this._ownerUnitsOfObject(type, id),
        },
        name as Parameters<typeof checkRightsWrite>[1],
        history,
        data[table]._data,
      );
      if (refusal) return refusal;
    }
  }

  // ...........................................................................
  /**
   * Returns why a write would move an object to another Owner Unit, or
   * undefined when it moves none
   */
  private async _ownerUnitMove(
    table: string,
    spec: ProtectedTable,
    rows: readonly Json[],
  ): Promise<string | undefined> {
    const ownerUnitOfRow = spec.ownerUnitOf;
    if (!ownerUnitOfRow || spec.objectIdOf) return;

    const ownerUnitOf = (row: Json) =>
      ownerUnitOfRow(row) ?? this._options.ownerUnit;
    const claims = new Map<string, Set<string | undefined>>();
    for (const row of rows) {
      if (typeof row.id !== 'string') continue;
      const units = claims.get(row.id) ?? new Set();
      units.add(ownerUnitOf(row));
      claims.set(row.id, units);
    }
    if (claims.size === 0) return;

    const ids = [...claims.keys()];
    for (const stored of await this._storedRows(table, 'id', ids)) {
      const id = stored.id as string;
      const before = ownerUnitOf(stored);
      for (const after of claims.get(id) as Set<string | undefined>) {
        if (after !== before) {
          return (
            `${spec.objectType} ${id}: the Owner Unit ${before} of the ` +
            `object never changes, not to ${after}`
          );
        }
      }
    }
  }

  // ...........................................................................
  /**
   * Reads the stored rows past the hooks whose column holds one of the
   * values
   */
  private async _storedRows(
    table: string,
    column: string,
    values: readonly string[],
  ): Promise<Json[]> {
    const rowsOf = (data: Rljson) =>
      (data[table] as unknown as { _data: Json[] })._data;

    if (values.length > lookupLimit) {
      const wanted = new Set<unknown>(values);
      return rowsOf(await this.io.dumpTable({ table })).filter((row) =>
        wanted.has(row[column]),
      );
    }
    const reads = values.map((value) =>
      this.io.readRows({ table, where: { [column]: value } }),
    );
    return (await Promise.all(reads)).flatMap(rowsOf);
  }

  // ...........................................................................
  /**
   * The Owner Units of all stored objects of a type that `can()` names by an
   * ID: rows whose `id` is the ID, and rows without `id` whose hash is the
   * ID, in every protected table of the type. Tables of parts are not
   * searched.
   */
  private async _ownerUnitsOfObject(
    objectType: string,
    objectId: string,
  ): Promise<{ ownerUnits: string[] } | { refuse: string }> {
    const tables = Object.entries(this._options.tables).filter(
      ([, spec]) => spec.objectType === objectType && !spec.objectIdOf,
    );
    if (tables.length === 0) {
      return {
        refuse: `no protected table holds objects of type ${objectType}`,
      };
    }

    const withId = await this._tablesWithId();
    const ownerUnits = new Set<string | undefined>();
    for (const [table, spec] of tables) {
      const byId = withId.has(table)
        ? await this._storedRows(table, 'id', [objectId])
        : [];
      const byHash = (
        await this._storedRows(table, '_hash', [objectId])
      ).filter((row) => typeof row.id !== 'string');
      for (const row of [...byId, ...byHash]) {
        ownerUnits.add(spec.ownerUnitOf?.(row) ?? this._options.ownerUnit);
      }
    }

    if (ownerUnits.size === 0) {
      return { refuse: `${objectType} ${objectId} is unknown` };
    }
    if (ownerUnits.has(undefined)) {
      return { refuse: `${objectType} ${objectId} names no Owner Unit` };
    }
    return { ownerUnits: [...ownerUnits] as string[] };
  }

  // ...........................................................................
  /** The keys of the tables that have a column `id` */
  private async _tablesWithId(): Promise<Set<string>> {
    const cfgs = await this.io.rawTableCfgs();
    return new Set(
      cfgs
        .filter((cfg) => cfg.columns.some((c) => c.key === 'id'))
        .map((cfg) => cfg.key),
    );
  }

  // ...........................................................................
  /** The protected table of a key; never a member of the object prototype */
  private _spec(table: string): ProtectedTable | undefined {
    const tables = this._options.tables;
    return Object.hasOwn(tables, table) ? tables[table] : undefined;
  }

  // ...........................................................................
  /** The context of `can()` with the rights data of a snapshot */
  private _context(snapshot: AccessSnapshot): AccessContext {
    const o = this._options;
    return {
      data: snapshot.data,
      ref: snapshot.ref,
      time: (o.now ?? Date.now)(),
      online: o.online?.() ?? true,
      org: snapshot.org,
      history: o.history,
      workflow: o.workflow,
      lock: o.lock,
    };
  }

  // ...........................................................................
  /**
   * Returns a function that decides about the object of a row, once per
   * object
   */
  private _decider(
    subject: Subject,
    verb: string,
    snapshot: AccessSnapshot,
  ): (row: Json, spec: ProtectedTable) => _RowDecision {
    const o = this._options;
    const ctx = this._context(snapshot);
    const decided = new Map<string, _RowDecision>();

    return (row, spec) => {
      const id = spec.objectIdOf?.(row) ?? idOf(row);
      const ownerUnit = spec.ownerUnitOf?.(row) ?? o.ownerUnit;
      const key = `${spec.objectType}\u0000${id}\u0000${ownerUnit}`;

      let result = decided.get(key);
      if (!result) {
        const object: AccessObject = {
          type: spec.objectType,
          id,
          ownerUnit: ownerUnit ?? '',
        };
        const decision =
          ownerUnit === undefined
            ? refusal('ownerUnit', 'the object names no Owner Unit', snapshot)
            : can(subject, `${spec.objectType}.${verb}`, object, ctx);
        result = { object, decision };
        decided.set(key, result);
      }
      return result;
    };
  }
}

// .............................................................................
/**
 * Up to this many objects, a write reads their stored rows one by one;
 * above it, the whole table at once
 */
const lookupLimit = 16;

// .............................................................................
interface _RowDecision {
  readonly object: AccessObject;
  readonly decision: Decision;
}

// .............................................................................
/** The column `id`, else the hash of the row, computed if it has none yet */
const idOf = (row: Json): string =>
  typeof row.id === 'string'
    ? row.id
    : (row._hash as string | undefined) ||
      (hsh<Json>(row, { updateExistingHashes: true, throwOnWrongHashes: false })
        ._hash as string);

// .............................................................................
const refusal = (
  rule: string,
  reason: string,
  snapshot: AccessSnapshot,
): Decision => ({
  allowed: false,
  step: 'deny',
  rule,
  reason,
  ref: snapshot.ref,
});

// .............................................................................
const noSubject = (reason: string, snapshot: AccessSnapshot): Decision =>
  refusal('noSubject', reason, snapshot);
