/**
 * Tests for the manifest fields Claude Code, Codex and Cursor share, and for each place one
 * host deliberately differs from the shared shape.
 *
 * @see https://code.claude.com/docs/en/plugins-reference
 * @see https://developers.openai.com/codex/plugins/build
 * @see https://github.com/ai-plugin-marketplace/template/blob/main/schemas/plugin.json
 */

import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { claudePluginManifestSchema } from './claude/schemas.js';
import { codexPluginManifestSchema } from './codex/schemas.js';
import { cursorPluginManifestSchema } from './cursor/schemas.js';

const hosts: [string, z.ZodType][] = [
  ['claude', claudePluginManifestSchema],
  ['codex', codexPluginManifestSchema],
  ['cursor', cursorPluginManifestSchema],
];

/** The messages of every issue a failed parse reports. */
function issueMessages(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe.each(hosts)('%s plugin manifest: shared fields', (_host, schema) => {
  it('explains a malformed name', () => {
    expect(issueMessages(schema, { name: 'My Plugin' })).toEqual([
      'name must be lowercase alphanumeric with hyphens, starting with a letter',
    ]);
  });

  it('explains a malformed version', () => {
    expect(issueMessages(schema, { name: 'p', version: 'latest' })).toEqual([
      'version must be a valid semver string',
    ]);
  });

  it('accepts a hooks path that starts with ./ and ends with .json', () => {
    expect(schema.safeParse({ name: 'p', hooks: './hooks/hooks.json' }).success).toBe(true);
  });

  it('rejects a hooks path that is not ./-relative or not a .json file', () => {
    expect(schema.safeParse({ name: 'p', hooks: 'hooks/hooks.json' }).success).toBe(false);
    expect(schema.safeParse({ name: 'p', hooks: './hooks/hooks.yaml' }).success).toBe(false);
  });

  it('rejects an author with an unknown field', () => {
    expect(schema.safeParse({ name: 'p', author: { name: 'A', role: 'x' } }).success).toBe(false);
  });
});

describe('homepage', () => {
  it('accepts any string on Claude and Codex', () => {
    expect(claudePluginManifestSchema.safeParse({ name: 'p', homepage: 'docs' }).success).toBe(
      true,
    );
    expect(codexPluginManifestSchema.safeParse({ name: 'p', homepage: 'docs' }).success).toBe(true);
  });

  it('requires a URL on Cursor', () => {
    expect(cursorPluginManifestSchema.safeParse({ name: 'p', homepage: 'docs' }).success).toBe(
      false,
    );
    expect(
      cursorPluginManifestSchema.safeParse({ name: 'p', homepage: 'https://example.com' }).success,
    ).toBe(true);
  });
});

describe('hooks path with an empty file name (./.json)', () => {
  it('is accepted on Claude and Codex', () => {
    for (const schema of [claudePluginManifestSchema, codexPluginManifestSchema]) {
      expect(schema.safeParse({ name: 'p', hooks: './.json' }).success).toBe(true);
    }
  });

  it('is rejected on Cursor', () => {
    expect(cursorPluginManifestSchema.safeParse({ name: 'p', hooks: './.json' }).success).toBe(
      false,
    );
  });
});

describe('mcpServers path', () => {
  it('must be a .json file on Claude and Cursor', () => {
    for (const schema of [claudePluginManifestSchema, cursorPluginManifestSchema]) {
      expect(schema.safeParse({ name: 'p', mcpServers: './mcp' }).success).toBe(false);
    }
  });

  it('may be any ./-relative path on Codex', () => {
    expect(codexPluginManifestSchema.safeParse({ name: 'p', mcpServers: './mcp' }).success).toBe(
      true,
    );
  });
});

describe('host-specific fields', () => {
  it('accepts outputStyles, lspServers and settings on Claude and Cursor but not Codex', () => {
    for (const field of ['outputStyles', 'lspServers', 'settings']) {
      const manifest = { name: 'p', [field]: {} };
      expect(claudePluginManifestSchema.safeParse(manifest).success).toBe(true);
      expect(cursorPluginManifestSchema.safeParse(manifest).success).toBe(true);
      expect(codexPluginManifestSchema.safeParse(manifest).success).toBe(false);
    }
  });

  it('accepts apps and interface on Codex only', () => {
    const manifest = { name: 'p', apps: './apps', interface: { displayName: 'P' } };
    expect(codexPluginManifestSchema.safeParse(manifest).success).toBe(true);
    expect(claudePluginManifestSchema.safeParse(manifest).success).toBe(false);
    expect(cursorPluginManifestSchema.safeParse(manifest).success).toBe(false);
  });
});
