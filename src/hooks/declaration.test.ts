/** Tests for the portable declaration in unified-model sections 6.3 and 6.7. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readHookSource } from './declaration.js';

let root: string;
function write(name: string, content: string): void {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-hooks-'));
  write('handlers/guard.sh', '#!/bin/sh\nexit 0\n');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const declaration = (body: string) => `version: 1\nhooks:\n  guard:\n${body}\n`;
const valid =
  '    moment: before-tool\n    tools: [shell]\n    handler: ./handlers/guard.sh\n    powers: [block]';

describe('portable hook source (§6.3, §6.7)', () => {
  it('accepts an ordered version 1 declaration with a valid handler', () => {
    write('hooks/hooks.yaml', declaration(valid));
    const result = readHookSource(root, 'example');
    expect(result.findings).toEqual([]);
    expect(result.hooks.map((hook) => hook.id)).toEqual(['guard']);
    expect(result.hooks[0]?.timeout).toBe(10);
  });

  it.each([
    ['missing powers', valid.replace('    powers: [block]', '')],
    ['unknown power', valid.replace('[block]', '[invent]')],
    ['unsupported power', valid.replace('[block]', '[change-input]')],
    ['unsupported moment', valid.replace('before-tool', 'after-tool')],
    [
      'session start block',
      valid.replace('before-tool', 'session-start').replace('    tools: [shell]\n', ''),
    ],
    ['missing tool matcher', valid.replace('    tools: [shell]\n', '')],
    ['unknown matcher', valid.replace('[shell]', '[web]')],
    ['missing handler', valid.replace('./handlers/guard.sh', './handlers/missing')],
    ['outside handler', valid.replace('./handlers/guard.sh', '../outside')],
    ['unknown host', `${valid}\n    on-failure: {other: allow}`],
    ['unknown fallback', `${valid}\n    fallback: unsafe`],
    ['invalid timeout', `${valid}\n    timeout: 0`],
  ])('rejects %s', (_label, body) => {
    write('hooks/hooks.yaml', declaration(body));
    expect(readHookSource(root, 'example').findings).toContainEqual(
      expect.objectContaining({ code: 'hook-declaration-invalid', severity: 'hard' }),
    );
  });

  it('rejects a handler symlink that escapes the plugin', () => {
    fs.symlinkSync('/bin/sh', path.join(root, 'handlers', 'external'));
    write(
      'hooks/hooks.yaml',
      declaration(valid.replace('./handlers/guard.sh', './handlers/external')),
    );
    expect(readHookSource(root, 'example').findings[0]?.code).toBe('hook-declaration-invalid');
  });

  it('reports legacy source without migrating it and rejects a source conflict', () => {
    write('hooks/claude.yaml', 'hooks: {}\n');
    expect(readHookSource(root, 'example').findings[0]?.code).toBe('hook-legacy-source');
    write('hooks/hooks.yaml', declaration(valid));
    expect(readHookSource(root, 'example').findings[0]).toMatchObject({
      code: 'hook-source-conflict',
      severity: 'hard',
    });
  });
});
