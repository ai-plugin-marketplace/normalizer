/** Offline evaluation 5A: measure generated entry descriptions without executing fixture code. */
import type { Dirent } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isRow } from './assertions.js';

/** Length is Unicode code points; overflow is measured against the 1,024-character limit. @internal */
export interface IDescriptionMeasurement {
  readonly plugin: string;
  readonly skills: readonly string[];
  readonly description: string;
  readonly length: number;
  readonly overflow: number;
}
/** One clause is the skill's authored description; clauses are joined in lexical skill order with a space. @internal */
export async function measureDescriptions(root: string): Promise<IDescriptionMeasurement[]> {
  const plugins = await readdir(join(root, 'plugins'), { withFileTypes: true });
  const results: IDescriptionMeasurement[] = [];
  for (const plugin of plugins
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const skills: string[] = [];
    const clauses: string[] = [];
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, 'plugins', plugin.name, 'skills'), {
        withFileTypes: true,
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        entries = [];
      } else {
        throw error;
      }
    }
    for (const skill of entries
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const text = await readFile(
        join(root, 'plugins', plugin.name, 'skills', skill.name, 'SKILL.md'),
        'utf8',
      );
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
      if (frontmatter === undefined) {
        throw new Error('Missing skill frontmatter');
      }
      const fields: unknown = parse(frontmatter);
      if (!isRow(fields)) {
        throw new Error('Invalid skill frontmatter');
      }
      if (fields['user-invocable'] !== false) {
        continue;
      }
      if (typeof fields['description'] !== 'string' || !fields['description'].trim()) {
        throw new Error('Agent-only skill requires a description');
      }
      skills.push(skill.name);
      clauses.push(fields['description'].trim());
    }
    const description = clauses.join(' ');
    const length = Array.from(description).length;
    results.push({
      plugin: plugin.name,
      skills,
      description,
      length,
      overflow: Math.max(0, length - 1024),
    });
  }
  return results;
}
