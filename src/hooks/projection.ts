/** Projects portable hooks using the capability grid and host-native hook envelopes. */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { failureBlockingSetting, momentSupport, toolCoverage } from '../capability-grid/lookup.js';
import type { Grid, HostId, PowerId } from '../capability-grid/schema.js';
import type { Finding, FindingCode } from '../findings.js';
import type { HostFileChange } from '../host-file-change.js';
import type { FeatureOutcome } from '../outcome-report.js';
import type { PortableHook } from './declaration.js';
import { renderFrontDoor } from './front-door.js';

/** Native names for each portable matcher; coverage is still checked against the grid. */
function nativeTools(tool: string, host: HostId): string[] {
  if (tool === 'shell') return ['Bash'];
  if (tool === 'file-edit')
    return host === 'codex' ? ['apply_patch'] : ['Edit', 'Write', 'NotebookEdit'];
  return [`mcp__${tool.slice(4).replace('/', '__')}`];
}

/** Escape an authored tool name for a host regular expression. */
function regexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Findings, outcomes and file changes for a single host. */
interface HookProjection {
  readonly changes: readonly HostFileChange[];
  readonly outcomes: readonly FeatureOutcome[];
  readonly findings: readonly Finding[];
}

/** Project one host's hooks, without mutating the plugin tree. */
export function projectHooksForHost(
  root: string,
  plugin: string,
  grid: Grid,
  host: 'claude-code' | 'codex',
  hooks: readonly PortableHook[],
  targeted: readonly string[],
): HookProjection {
  const changes: HostFileChange[] = [];
  const outcomes: FeatureOutcome[] = [];
  const findings: Finding[] = [];
  const included: PortableHook[] = [];
  const limits: Record<string, number> = {};
  const units: Record<string, string> = {};
  for (const hook of hooks) {
    const local: Finding[] = [];
    const add = (code: FindingCode, severity: Finding['severity'], message: string): void => {
      local.push({ code, severity, plugin, message: `Hook ${hook.id} on ${host}: ${message}` });
    };
    const moment = momentSupport(grid, host, hook.moment);
    if (
      moment?.invocationDeadline !== undefined &&
      (moment.invocationDeadline <= 2 ||
        (hook.timeoutAuthored === true && hook.timeout > moment.invocationDeadline - 2))
    ) {
      add(
        'hook-declaration-invalid',
        'hard',
        `timeout ${String(hook.timeout)}s exceeds the supported budget of ${String(moment.invocationDeadline - 2)}s.`,
      );
    }
    const names = hook.tools.flatMap((tool) => nativeTools(tool, host));
    const uncovered = names.some(
      (tool) => toolCoverage(grid, host, hook.moment, tool)?.status !== 'covered',
    );
    const unavailable =
      moment === undefined ||
      !moment.enabledByDefault ||
      hook.powers.some((power) => !moment.powers[power as PowerId].granted) ||
      uncovered;
    const fallback = typeof hook.fallback === 'string' ? hook.fallback : hook.fallback?.[host];
    let omitted = false;
    if (unavailable) {
      const selected = fallback ?? (hook.powers.includes('block') ? 'required' : 'omit');
      if (selected === 'omit') {
        omitted = true;
        add('hook-fallback-applied', 'soft', 'fallback omit applies.');
        add('hook-omitted', 'soft', 'the hook is omitted.');
      } else {
        add(
          'hook-power-unavailable',
          'hard',
          `requested power or tool is unavailable; fallback ${selected} cannot deliver it.`,
        );
      }
      if (moment !== undefined && moment.failedEvaluations.length > 0) {
        add(
          'native-form-refuted',
          'soft',
          `the native event is contradicted by ${moment.failedEvaluations.map((e) => e.ref).join(', ')}.`,
        );
      }
    } else if (fallback !== undefined) {
      add('hook-fallback-unused', 'soft', `fallback ${fallback} is unused.`);
    }
    const setting = failureBlockingSetting(grid, host, hook.moment);
    const protective = hook.powers.includes('block');
    const canGuardFrontDoor =
      protective && (moment?.powers.block.blocksOnHandlerFailure === true || setting !== undefined);
    let requiredHostVersion: string | undefined;
    if (!omitted && protective && !unavailable) {
      if (setting !== undefined) {
        requiredHostVersion = setting.minHostVersion;
        add(
          'hook-host-version-required',
          'soft',
          `failure blocking requires host version ${setting.minHostVersion} or later.`,
        );
      } else if (!canGuardFrontDoor) {
        if (hook.onFailure?.[host] !== 'allow')
          add(
            'hook-failure-policy-required',
            'hard',
            'a front-door failure needs an on-failure policy.',
          );
        else
          add(
            'hook-failure-unguarded',
            'soft',
            'on-failure allow permits an action when the front door fails.',
          );
      }
    }
    if (
      hook.onFailure?.[host] !== undefined &&
      (!protective || canGuardFrontDoor || unavailable || omitted)
    ) {
      add('hook-failure-policy-unused', 'soft', 'the on-failure entry is unused.');
    }
    for (const other of Object.keys(hook.onFailure ?? {})) {
      if (!targeted.includes(other) && host === targeted[0])
        add(
          'hook-failure-policy-unused',
          'soft',
          `on-failure entry for untargeted host ${other} is unused.`,
        );
    }
    if (typeof hook.fallback === 'object') {
      for (const other of Object.keys(hook.fallback)) {
        if (!targeted.includes(other) && host === targeted[0])
          add(
            'hook-fallback-unused',
            'soft',
            `fallback entry for untargeted host ${other} is unused.`,
          );
      }
    }
    if (!omitted && !unavailable) {
      if (
        moment.contextLimit !== undefined &&
        hook.powers.includes('add-context') &&
        hooks.filter(
          (other) => other.moment === hook.moment && other.powers.includes('add-context'),
        ).length > 1
      ) {
        add(
          'hook-context-truncation-risk',
          'soft',
          'combined handler context may exceed the host limit.',
        );
      }
      included.push(
        moment.invocationDeadline === undefined
          ? hook
          : { ...hook, timeout: Math.min(hook.timeout, moment.invocationDeadline - 2) },
      );
      if (moment.contextLimit !== undefined) {
        limits[hook.moment] = moment.contextLimit.amount;
        units[hook.moment] = moment.contextLimit.unit;
      }
    }
    const common = {
      feature: `hooks.${hook.moment}`,
      subject: hook.id,
      host,
      findings: local,
      ...(requiredHostVersion === undefined ? {} : { requiredHostVersion }),
    };
    if (omitted || unavailable)
      outcomes.push({ ...common, implementation: 'unavailable', fidelity: ['omitted'] });
    else outcomes.push({ ...common, implementation: 'native', fidelity: [] });
    findings.push(...local);
  }
  if (included.length > 0) {
    const events: Record<string, unknown[]> = {};
    for (const moment of ['before-tool', 'session-start'] as const) {
      const selected = included.filter((hook) => hook.moment === moment);
      if (selected.length === 0) continue;
      const nativeEvent = moment === 'before-tool' ? 'PreToolUse' : 'SessionStart';
      const matcher = [
        ...new Set(
          selected.flatMap((hook) => hook.tools.flatMap((tool) => nativeTools(tool, host))),
        ),
      ]
        .map(regexLiteral)
        .join('|');
      const command = `sh "\${${host === 'codex' ? 'PLUGIN_ROOT' : 'CLAUDE_PLUGIN_ROOT'}}/hooks/front-door" ${host} ${moment}`;
      const blocks = selected.some((hook) => hook.powers.includes('block'));
      events[nativeEvent] = [
        {
          ...(moment === 'before-tool' ? { matcher: `^(?:${matcher})$` } : {}),
          hooks: [
            {
              type: 'command',
              command,
              ...(blocks && failureBlockingSetting(grid, host, moment) !== undefined
                ? { onFailure: 'block' }
                : {}),
            },
          ],
        },
      ];
    }
    const hookFile = host === 'codex' ? 'hooks/codex.json' : 'hooks/claude.json';
    const manifest = host === 'codex' ? '.codex-plugin/plugin.json' : '.claude-plugin/plugin.json';
    try {
      const manifestFile = path.join(root, manifest);
      const contents: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (contents === null || typeof contents !== 'object' || Array.isArray(contents))
        throw new Error('manifest must be an object');
      changes.push({
        kind: 'write',
        path: 'hooks/front-door',
        mode: 0o755,
        content: renderFrontDoor({ [host]: { hooks: included, limits, units } }),
      });
      changes.push({
        kind: 'write',
        path: hookFile,
        content: `${JSON.stringify({ hooks: events }, null, 2)}\n`,
      });
      changes.push({
        kind: 'write',
        path: manifest,
        content: `${JSON.stringify({ ...contents, hooks: `./${hookFile}` }, null, 2)}\n`,
      });
    } catch (error) {
      findings.push({
        code: 'hook-declaration-invalid',
        severity: 'hard',
        plugin,
        message: `Cannot write ${host} hook manifest: ${String(error)}`,
      });
    }
  }
  return { changes, outcomes, findings };
}
