/// <reference types="node" />

import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import { proofread } from '../services/proofread';
import type { Env, NoteViewModel } from '../types';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

vi.mock('../services/proofread', () => ({ proofread: vi.fn() }));

const owner = 'owner@example.com';
const content = '  안되요.\n';
const suggestion = {
  changes: [{ before: '안되요', after: '안 돼요' }],
  suggested: '  안 돼요.\n',
};
let db: DatabaseSync;
let env: Env;
let jobs: Promise<unknown>[];

beforeEach(() => {
  db = createMigratedDatabase();
  db.exec(`INSERT INTO books (id, user_id, charge_id, isbn, title, author, charge_date, due_date)
    VALUES (1, 1, 'c1', '111', 'Book', 'A', '2026-11-01', '2026-11-30')`);
  env = {
    DB: createSqliteD1(db),
    ENVIRONMENT: 'development',
    ADMIN_EMAIL: owner,
    DEV_AUTH_EMAIL: owner,
    AI: {},
  } as Env;
  jobs = [];
  vi.mocked(proofread).mockReset().mockResolvedValue(suggestion);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

function request(method: string, path: string, body?: unknown) {
  return worker.fetch(
    new Request(`http://localhost/api/${path}`, {
      method,
      body: JSON.stringify(body),
    }),
    env,
    {
      waitUntil(job: Promise<unknown>) {
        jobs.push(job);
      },
    } as ExecutionContext,
  );
}

async function save(body?: unknown) {
  const response = body
    ? await request('PUT', 'notes/1', body)
    : await request('POST', 'books/1/notes', { content });
  expect(response.status).toBe(body ? 200 : 201);
  return (await response.json<{ note: NoteViewModel }>()).note;
}

async function notes(path = 'books/1/notes') {
  const response = await request('GET', path);
  return (await response.json<{ notes: NoteViewModel[] }>()).notes;
}

async function ready() {
  await Promise.all(jobs);
  const [note] = await notes();
  if (note.proofread?.status !== 'ready') throw new Error('No suggestion');
  return note.proofread.version;
}

function deferCheck() {
  let resolve!: (result: typeof suggestion) => void;
  vi.mocked(proofread).mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  return resolve;
}

describe('reading note proofreading', () => {
  it('saves verbatim before the check finishes, exposes changes on both screens and only saves an explicit edit', async () => {
    const resolve = deferCheck();
    expect(await save()).toMatchObject({
      content,
      proofread: { status: 'pending' },
    });
    expect(jobs).toHaveLength(1);
    resolve(suggestion);
    const version = await ready();
    expect(proofread).toHaveBeenCalledWith(env.AI, content);
    const [note] = await notes('books/1');
    expect(note).toMatchObject({
      content,
      proofread: { status: 'ready', version, ...suggestion },
    });
    expect(await notes()).toEqual([note]);
    await save({ page_number: 12, content });
    expect(jobs).toHaveLength(1);
    vi.mocked(proofread).mockResolvedValueOnce(null);
    const edited = await save({
      proofread_version: version,
      content: '안 돼요!',
    });
    expect(edited).toMatchObject({
      content: '안 돼요!',
      pageNumber: 12,
      proofread: { status: 'pending' },
    });
    await Promise.all(jobs);
    expect(jobs).toHaveLength(2);
    expect((await notes())[0].proofread).toBeUndefined();
  });

  it('scopes dismissal and rejects obsolete decisions, even after editing back to dismissed text', async () => {
    await save();
    const proofread_version = await ready();
    env.DEV_AUTH_EMAIL = 'other@example.com';
    expect(
      (await request('PUT', 'notes/1', { proofread_version })).status,
    ).toBe(404);
    env.DEV_AUTH_EMAIL = owner;
    expect((await save({ proofread_version })).proofread).toBeUndefined();
    expect(
      (await request('PUT', 'notes/1', { proofread_version, content: 'stale' }))
        .status,
    ).toBe(409);
    await save({ content: '다른 글' });
    const newer = await ready();
    await save({ content });
    await Promise.all(jobs);
    expect(proofread).toHaveBeenCalledTimes(2);
    expect(
      (await request('PUT', 'notes/1', { proofread_version: newer })).status,
    ).toBe(409);
    const [note] = await notes();
    expect(note.content).toBe(content);
    expect(note.proofread).toBeUndefined();
  });

  it('keeps a newer check pending when an earlier suggestion arrives first', async () => {
    const first = deferCheck();
    const second = deferCheck();
    await save();
    await vi.waitFor(() => expect(proofread).toHaveBeenCalledTimes(1));
    await save({ content: '수정' });

    first(suggestion);
    await jobs[0];
    expect((await notes())[0]).toMatchObject({
      content: '수정',
      proofread: { status: 'pending' },
    });

    const latest = {
      changes: [{ before: '수정', after: '수정됨' }],
      suggested: '수정됨',
    };
    second(latest);
    await ready();
    expect((await notes())[0].proofread).toMatchObject(latest);
  });

  it('drops in-flight answers after edits and deletion', async () => {
    const resolveFirst = deferCheck();
    await save();
    await vi.waitFor(() => expect(proofread).toHaveBeenCalledTimes(1));
    vi.mocked(proofread).mockResolvedValueOnce(null);
    await save({ content: '수정' });
    await jobs[1];
    resolveFirst(suggestion);
    await jobs[0];
    expect((await notes())[0].proofread).toBeUndefined();

    const resolveLast = deferCheck();
    await save({ content });
    await vi.waitFor(() => expect(proofread).toHaveBeenCalledTimes(3));
    expect((await request('DELETE', 'notes/1')).status).toBe(200);
    resolveLast(suggestion);
    await jobs[2];
    expect(await notes()).toEqual([]);
  });

  it('stops polling after a background write failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.exec(`CREATE TRIGGER fail_proof BEFORE UPDATE OF proof_result ON notes
      BEGIN SELECT RAISE(ABORT, 'proof write failed'); END`);
    await save();
    await Promise.all(jobs);
    expect((await notes())[0].proofread?.status).toBe('pending');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    expect((await notes())[0].proofread).toBeUndefined();
  });

  it('keeps saved content and never logs provider errors containing the note', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(proofread).mockRejectedValueOnce(new Error(content));
    await save();
    await Promise.all(jobs);
    const [note] = await notes();
    expect(note.content).toBe(content);
    expect(note.proofread).toBeUndefined();
    expect(warn.mock.calls.flat().map(String).join('')).not.toContain(content);
  });
});
