/** Host projection assertions follow unified-model sections 6.3, 6.4 and 6.7. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projectPluginForHosts } from '../host-projection.js';

let root: string;
function write(name: string, content: string): void {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-projection-'));
  write('.claude-plugin/plugin.json', '{"name":"test"}');
  write('.codex-plugin/plugin.json', '{"name":"test"}');
  write('handlers/guard', '#!/bin/sh\necho "{}"\n');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const source = (extra = '') => `version: 1\nhooks:\n  guard:\n    moment: before-tool\n    tools: [shell]\n    handler: ./handlers/guard\n    powers: [block]\n${extra}`;

function project(extra = '') {
  write('hooks/hooks.yaml', source(extra));
  return projectPluginForHosts({ pluginDir: root, targets: ['claude', 'codex'] });
}

describe('hook host projection (§6.7)', () => {
  it('requires an explicit Codex failure policy for a blocking hook', () => {
    const result = project();
    expect(result.hosts[1]?.findings).toContainEqual(expect.objectContaining({ code: 'hook-failure-policy-required', severity: 'hard' }));
  });
  it('writes host configurations and manifests, with versioned Claude failure blocking', () => {
    const result = project('    on-failure: {codex: allow}\n');
    for (const host of result.hosts) {
      expect(host.outcomes).toContainEqual(expect.objectContaining({ feature: 'hooks.before-tool', subject: 'guard', implementation: 'native', fidelity: [] }));
      expect(host.changes).toContainEqual(expect.objectContaining({ kind: 'write', path: 'hooks/front-door', mode: 0o755 }));
      const hookPath = host.target === 'claude' ? 'hooks/claude.json' : 'hooks/codex.json';
      const config = host.changes.find((change) => change.kind === 'write' && change.path === hookPath);
      expect(config?.kind).toBe('write');
      if (config?.kind !== 'write') throw new Error('missing configuration');
      const parsed: unknown = JSON.parse(config.content);
      expect(parsed).toMatchObject({ hooks: { PreToolUse: [ { hooks: [ { type: 'command' } ] } ] } });
      if (host.target === 'claude') expect(parsed).toMatchObject({ hooks: { PreToolUse: [{ hooks: [{ onFailure: 'block' }] }] } });
      const manifest = host.changes.find((change) => change.kind === 'write' && change.path === `.${host.target}-plugin/plugin.json`);
      expect(manifest?.kind === 'write' && JSON.parse(manifest.content)).toMatchObject({ hooks: `./${hookPath}` });
      expect(host.changes.some((change) => change.kind === 'write' && change.path === 'hooks/hooks.json')).toBe(false);
    }
    expect(result.hosts[0]?.outcomes[0]).toMatchObject({ requiredHostVersion: expect.any(String), findings: [expect.objectContaining({ code: 'hook-host-version-required' })] });
    expect(result.hosts[1]?.findings).toContainEqual(expect.objectContaining({ code: 'hook-failure-unguarded', severity: 'soft' }));
  });
  it('reports ignored host-specific policies and fallbacks', () => {
    const result = project('    on-failure: {codex: allow, claude-code: allow, claude-ai-chat: allow}\n    fallback: {codex: omit}\n');
    expect(result.hosts[0]?.findings).toContainEqual(expect.objectContaining({ code: 'hook-failure-policy-unused' }));
    expect(result.hosts[1]?.findings).toContainEqual(expect.objectContaining({ code: 'hook-fallback-unused' }));
  });
});
