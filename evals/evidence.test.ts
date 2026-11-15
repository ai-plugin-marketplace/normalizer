/** Filesystem aliases and optional host identities must preserve invocation ownership. */
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { hookEvidence } from './evidence.js';
import type { IInvocationIdentity } from './evidence.js';
import type { Row } from './assertions.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** Owned real directories keep path-identity tests independent of host execution. */
async function workspace(base = tmpdir()) {
  const root = await realpath(await mkdtemp(join(base, 'eval-evidence-')));
  roots.push(root);
  const project = join(root, 'project');
  const other = join(root, 'other');
  const alias = join(root, 'project-alias');
  await mkdir(project);
  await mkdir(other);
  await symlink(project, alias);
  const now = Date.now();
  const identity: IInvocationIdentity = {
    invocationId: 'current-invocation',
    startedAt: now - 10000,
    endedAt: now + 10000,
    project,
    sessionId: 'current-session',
  };
  return { root, project, other, alias, identity };
}

/** Native payload fields remain optional; ownership is always supplied by the recorder. */
function hook(identity: IInvocationIdentity, payload: Row): Row {
  return {
    event: 'SessionStart',
    invocationId: identity.invocationId,
    ts: new Date().toISOString(),
    stdin: JSON.stringify(payload),
  };
}

it.each(['hook', 'transcript', 'both'] as const)(
  'accepts trailing separators in the %s cwd',
  async (source) => {
    const { project, identity } = await workspace();
    const hooks = [
      hook(identity, {
        session_id: 'current-session',
        cwd: source === 'transcript' ? project : `${project}/`,
      }),
    ];
    const transcript = [
      {
        type: 'thread.started',
        thread_id: 'current-session',
        cwd: source === 'hook' ? project : `${project}/`,
      },
    ];
    const result = await hookEvidence(hooks, 'codex', identity, transcript);
    expect(result.failureReason).toBeUndefined();
    expect(result.hooks).toEqual(hooks);
  },
);

it.each(['hook', 'transcript', 'both'] as const)(
  'accepts a symlink alias in the %s cwd',
  async (source) => {
    const { project, alias, identity } = await workspace();
    expect(await realpath(alias)).toBe(await realpath(project));
    const hooks = [
      hook(identity, {
        session_id: 'current-session',
        cwd: source === 'transcript' ? project : alias,
      }),
    ];
    const transcript = [
      {
        type: 'thread.started',
        thread_id: 'current-session',
        cwd: source === 'hook' ? project : alias,
      },
    ];
    const result = await hookEvidence(hooks, 'codex', identity, transcript);
    expect(result.failureReason).toBeUndefined();
    expect(result.hooks).toEqual(hooks);
  },
);

it.skipIf(process.platform !== 'darwin')(
  'accepts /var and /private/var spellings of the same workspace',
  async () => {
    const { project, identity } = await workspace('/private/var/tmp');
    const alias = project.replace(/^\/private(?=\/var\/)/, '');
    expect(alias).not.toBe(project);
    expect(await realpath(alias)).toBe(await realpath(project));
    const hooks = [hook(identity, { cwd: alias })];
    const result = await hookEvidence(hooks, 'codex', identity, [
      { type: 'thread.started', cwd: alias },
    ]);
    expect(result.failureReason).toBeUndefined();
    expect(result.hooks).toEqual(hooks);
  },
);

it.each(['hook', 'transcript'] as const)(
  'rejects a %s cwd alias that resolves to another directory',
  async (source) => {
    const { project, root, other, identity } = await workspace();
    const outsideAlias = join(root, 'outside-alias');
    await symlink(other, outsideAlias);
    const hooks = [hook(identity, { cwd: source === 'hook' ? outsideAlias : project })];
    const result = await hookEvidence(hooks, 'codex', identity, [
      { type: 'thread.started', cwd: source === 'transcript' ? outsideAlias : project },
    ]);
    expect(result.hooks).toEqual([]);
    expect(result.failureReason).toMatch(/does not belong/);
  },
);

it.each(['hook', 'transcript'] as const)(
  'explicitly rejects an unresolvable %s cwd',
  async (source) => {
    const { project, root, identity } = await workspace();
    const missing = join(root, 'missing');
    const hooks = [hook(identity, { cwd: source === 'hook' ? missing : project })];
    const result = await hookEvidence(hooks, 'codex', identity, [
      { type: 'thread.started', cwd: source === 'transcript' ? missing : project },
    ]);
    expect(result.hooks).toEqual([]);
    expect(result.failureReason).toMatch(/workspace.*could not be resolved/i);
  },
);

it.each(['session_id', 'thread_id'])(
  'accepts a hook %s when the transcript session is unknown',
  async (field) => {
    const { project, identity } = await workspace();
    const { sessionId: _sessionId, ...unknownIdentity } = identity;
    const hooks = [hook(identity, { [field]: 'native-session', cwd: project })];
    const result = await hookEvidence(hooks, 'codex', unknownIdentity, [
      { type: 'turn.completed' },
    ]);
    expect(result.failureReason).toBeUndefined();
    expect(result.hooks).toEqual(hooks);
  },
);

it.each(['session_id', 'thread_id'])(
  'rejects a conflicting hook %s when the expected session is known',
  async (field) => {
    const { project, identity } = await workspace();
    const result = await hookEvidence(
      [hook(identity, { [field]: 'foreign-session', cwd: project })],
      'codex',
      identity,
      [{ type: 'thread.started', thread_id: 'current-session' }],
    );
    expect(result.hooks).toEqual([]);
    expect(result.failureReason).toMatch(/does not belong/);
  },
);

it.each(['marker', 'timestamp'])(
  'keeps %s ownership checks when the transcript session is unknown',
  async (field) => {
    const { project, identity } = await workspace();
    const { sessionId: _sessionId, ...unknownIdentity } = identity;
    const row = hook(identity, { session_id: 'native-session', cwd: project });
    const foreign =
      field === 'marker'
        ? { ...row, invocationId: 'prior-invocation' }
        : { ...row, ts: '2020-01-01T00:00:00Z' };
    const result = await hookEvidence([foreign], 'codex', unknownIdentity, [
      { type: 'turn.completed' },
    ]);
    expect(result.hooks).toEqual([]);
    expect(result.failureReason).toMatch(/does not belong/);
  },
);
