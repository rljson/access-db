// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { describe, expect, it } from 'vitest';

import { AccessDb } from '../src/access-db.ts';

describe('AccessDb', () => {
  it('greets with the greeting', () => {
    expect(new AccessDb('Hi').greet('Ada')).toBe('Hi, Ada!');
  });

  it('example() greets with Hello', () => {
    expect(AccessDb.example().greet('Ada')).toBe('Hello, Ada!');
    expect(AccessDb.example({ greeting: 'Hey' }).greeting).toBe('Hey');
  });
});
