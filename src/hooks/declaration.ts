/** Reads and validates the portable hook source (unified model sections 6.3 and 6.7). */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { Validator } from '@cfworker/json-schema';
import type { Schema } from '@cfworker/json-schema';
import { parse } from 'yaml';
import { z } from 'zod';

import type { Finding } from '../findings.js';
import schema from './hooks.schema.json' with { type: 'json' };

/** Values used after JSON Schema validation; unsupported vocabulary is rejected separately. */
const hookShape = z.object({
  moment: z.string(),
  handler: z.string(),
  powers: z.array(z.string()),
  tools: z.array(z.string()).optional(),
  fallback: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  'on-failure': z.record(z.string(), z.string()).optional(),
  timeout: z.number().optional(),
});
const sourceShape = z.object({ version: z.literal(1), hooks: z.record(z.string(), hookShape) });
const validator = new Validator(schema as Schema, '2020-12');

/** A validated first-slice hook, preserving source order. */
export interface PortableHook {
  readonly id: string;
  readonly moment: 'before-tool' | 'session-start';
  readonly handler: string;
  readonly powers: readonly string[];
  readonly tools: readonly string[];
  readonly fallback?: string | Record<string, string>;
  readonly onFailure?: Record<string, string>;
  readonly timeout: number;
  /** Whether the timeout was explicitly authored rather than defaulted. */
  readonly timeoutAuthored?: boolean;
}

/** The source result distinguishes no source, legacy input, and portable input. */
export interface HookSource {
  readonly kind: 'none' | 'legacy' | 'portable' | 'invalid';
  readonly hooks: readonly PortableHook[];
  readonly findings: readonly Finding[];
}

/** The resolved handler must be a regular file within the real plugin root. */
function validHandler(root: string, handler: string): boolean {
  try {
    if (path.isAbsolute(handler)) return false;
    const base = fs.realpathSync(root);
    const resolved = fs.realpathSync(path.resolve(root, handler));
    const relative = path.relative(base, resolved);
    return (
      relative !== '' &&
      !relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative) &&
      fs.statSync(resolved).isFile()
    );
  } catch {
    return false;
  }
}

/** Read one hook source and return findings rather than throwing on authored errors. */
export function readHookSource(root: string, plugin: string): HookSource {
  const portable = path.join(root, 'hooks/hooks.yaml');
  const legacy = path.join(root, 'hooks/claude.yaml');
  const hasPortable = fs.existsSync(portable);
  const hasLegacy = fs.existsSync(legacy);
  const finding = (
    code: Finding['code'],
    severity: Finding['severity'],
    message: string,
  ): HookSource => ({
    kind: severity === 'hard' ? 'invalid' : 'legacy',
    hooks: [],
    findings: [{ code, severity, plugin, message }],
  });
  if (hasPortable && hasLegacy)
    return finding('hook-source-conflict', 'hard', 'Both portable and legacy hook sources exist.');
  if (hasLegacy) return finding('hook-legacy-source', 'soft', 'The legacy hook source is in use.');
  if (!hasPortable) return { kind: 'none', hooks: [], findings: [] };
  try {
    const data: unknown = parse(fs.readFileSync(portable, 'utf8'));
    const validation = validator.validate(data);
    if (!validation.valid)
      return finding(
        'hook-declaration-invalid',
        'hard',
        `Invalid hook declaration: ${validation.errors.map((error) => error.error).join('; ')}`,
      );
    const parsed = sourceShape.parse(data);
    const hooks: PortableHook[] = [];
    for (const [id, hook] of Object.entries(parsed.hooks)) {
      if (
        (hook.moment !== 'before-tool' && hook.moment !== 'session-start') ||
        hook.powers.some(
          (power) =>
            ![
              'observe',
              'add-context',
              ...(hook.moment === 'before-tool' ? ['block'] : []),
            ].includes(power),
        ) ||
        (hook.moment === 'session-start' && hook.tools !== undefined) ||
        !Number.isFinite(hook.timeout ?? 10) ||
        !validHandler(root, hook.handler)
      ) {
        return finding(
          'hook-declaration-invalid',
          'hard',
          `Hook ${id} uses an unsupported combination or invalid handler.`,
        );
      }
      hooks.push({
        id,
        moment: hook.moment,
        handler: hook.handler,
        powers: hook.powers,
        tools: hook.tools ?? [],
        ...(hook.fallback === undefined ? {} : { fallback: hook.fallback }),
        ...(hook['on-failure'] === undefined ? {} : { onFailure: hook['on-failure'] }),
        timeout: hook.timeout ?? 10,
        ...(hook.timeout === undefined ? {} : { timeoutAuthored: true }),
      });
    }
    return { kind: 'portable', hooks, findings: [] };
  } catch (error) {
    return finding(
      'hook-declaration-invalid',
      'hard',
      `Cannot read hook declaration: ${String(error)}`,
    );
  }
}
