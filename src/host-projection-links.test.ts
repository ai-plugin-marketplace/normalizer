/**
 * How links and unsearchable directories in a plugin show up in projection findings.
 *
 * Every row places one kind of link at one place in a plugin, optionally makes one directory
 * unsearchable, and states the findings expected: the code, severity and message each kind of
 * place reports. A row names, as a host would, the path through the plugin, not where a link leads.
 *
 * Link kinds: `none` (the plain file or directory), `internal` (a link to `shared/<name>` in the
 * plugin), `external` (a link to a sibling directory outside the plugin), `dangling-internal` and
 * `dangling-external` (links to a missing name inside or outside it), `loop` (a link to itself).
 *
 * Places: `leaf` (`skills/deploy/SKILL.md`), `intermediate` (`skills/deploy`), `skills-root`
 * (`skills`), `manifest` (`.codex-plugin/plugin.json`, naming `./extra/`, beside a misplaced
 * `extra/deploy/SKILL.md` that states an audience), `policy` (`skills/deploy/agents/openai.yaml`).
 *
 * Permission `unsearchable-parent` makes the directory that holds what the link leads to (the link
 * itself, for `none` and `loop`) unsearchable.
 *
 * A host manifest that is a link pointing outside the plugin is not read and counts as naming every
 * directory, so the misplaced skill stays `hard` whatever the manifest holds.
 *
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md#41-general-requirements
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projectPluginForHosts } from './index.js';

type Kind = 'none' | 'internal' | 'external' | 'dangling-internal' | 'dangling-external' | 'loop';
type Place = 'leaf' | 'intermediate' | 'skills-root' | 'manifest' | 'policy';
type Permission = 'normal' | 'unsearchable-parent';
type Expected = readonly [severity: string, code: string, message: string | RegExp];

/** What a row expects: plugin-level findings, Codex source findings, and skills projected. */
interface Outcome {
  readonly findings: readonly Expected[];
  readonly codex?: readonly Expected[];
  readonly projected: 0 | 1;
}

const SKILL = '---\nname: deploy\ndescription: Does deploy.\naudience: user\n---\n# deploy\n';
const POLICY = 'interface:\n  display_name: Deploy\n';
const MANIFEST = '{"name":"ops","skills":["./extra/"]}\n';

const UNREADABLE = 'source-unreadable';
const MISPLACED_CODE = 'skill-location-unsupported';
const MISPLACED =
  "extra/deploy/SKILL.md states an audience, but only skills/<name>/SKILL.md is read: the audience would not be enforced, and its keys would stay in every host's output";
const NOT_A_FILE = 'skills/deploy/SKILL.md: is not a regular file, so the skill is not read';
const DANGLING_DIR =
  'skills/deploy: is a dangling link: what it points to does not exist, so nothing can be read there';
const OUTSIDE_DIR =
  'skills/deploy: is a link to a directory outside the plugin, so the skill is not read';
const SKILLS_UNRESOLVED = 'skills: does not resolve within the plugin, so its skills are not read';
const POLICY_UNRESOLVED =
  'skill "deploy" on Codex: skills/deploy/agents/openai.yaml does not resolve within the plugin, so implicit invocation cannot be turned off in it';
const POLICY_NOT_A_FILE =
  'skill "deploy" on Codex: skills/deploy/agents/openai.yaml is not a regular file, so implicit invocation cannot be turned off in it';
const unsearched = (dir: string) =>
  `${dir}: could not be searched, so a SKILL.md under it that states an audience would go unnoticed`;
/** A read error, naming the plugin path and the path the error was raised on, as written. */
const eacces = (rel: string, raisedOn: string) =>
  new RegExp(
    `^${rel.replaceAll('.', '\\.')}: could not be read \\(EACCES: .*/ops/${raisedOn.replaceAll('.', '\\.')}'\\)$`,
  );

const soft = (message: string | RegExp): Expected => ['soft', UNREADABLE, message];
const hard = (message: string | RegExp): Expected => ['hard', UNREADABLE, message];
const misplaced = (severity: 'hard' | 'soft'): Expected => [severity, MISPLACED_CODE, MISPLACED];

/** Projected, no findings. */
const CLEAN: Outcome = { findings: [], projected: 1 };
const THROWS = 'throws';

const ROWS: readonly (readonly [Kind, Place, Permission, Outcome | typeof THROWS])[] = [
  ['none', 'leaf', 'normal', CLEAN],
  [
    'none',
    'leaf',
    'unsearchable-parent',
    { findings: [hard(eacces('skills/deploy/SKILL.md', 'skills/deploy/SKILL.md'))], projected: 0 },
  ],
  ['none', 'intermediate', 'normal', CLEAN],
  [
    'none',
    'intermediate',
    'unsearchable-parent',
    {
      findings: [
        hard(eacces('skills/deploy/SKILL.md', 'skills/deploy')),
        soft(unsearched('skills/deploy')),
      ],
      projected: 0,
    },
  ],
  ['none', 'skills-root', 'normal', CLEAN],
  // The plugin directory itself cannot be searched: a caller error, raised rather than reported.
  ['none', 'skills-root', 'unsearchable-parent', THROWS],
  ['none', 'manifest', 'normal', { findings: [misplaced('hard')], projected: 1 }],
  ['none', 'manifest', 'unsearchable-parent', { findings: [misplaced('soft')], projected: 1 }],
  ['none', 'policy', 'normal', CLEAN],
  ['none', 'policy', 'unsearchable-parent', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],

  ['internal', 'leaf', 'normal', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  ['internal', 'leaf', 'unsearchable-parent', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  ['internal', 'intermediate', 'normal', CLEAN],
  [
    'internal',
    'intermediate',
    'unsearchable-parent',
    { findings: [hard(DANGLING_DIR), soft(unsearched('shared/deploy'))], projected: 0 },
  ],
  ['internal', 'skills-root', 'normal', CLEAN],
  [
    'internal',
    'skills-root',
    'unsearchable-parent',
    { findings: [hard(SKILLS_UNRESOLVED), soft(unsearched('shared/skills'))], projected: 0 },
  ],
  ['internal', 'manifest', 'normal', { findings: [misplaced('hard')], projected: 1 }],
  ['internal', 'manifest', 'unsearchable-parent', { findings: [misplaced('soft')], projected: 1 }],
  ['internal', 'policy', 'normal', { ...CLEAN, codex: [hard(POLICY_NOT_A_FILE)] }],
  ['internal', 'policy', 'unsearchable-parent', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],

  ['external', 'leaf', 'normal', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  ['external', 'leaf', 'unsearchable-parent', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  ['external', 'intermediate', 'normal', { findings: [hard(OUTSIDE_DIR)], projected: 0 }],
  [
    'external',
    'intermediate',
    'unsearchable-parent',
    { findings: [hard(DANGLING_DIR)], projected: 0 },
  ],
  ['external', 'skills-root', 'normal', { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 }],
  [
    'external',
    'skills-root',
    'unsearchable-parent',
    { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 },
  ],
  // A manifest that is a link pointing outside the plugin counts as naming every directory.
  ['external', 'manifest', 'normal', { findings: [misplaced('hard')], projected: 1 }],
  ['external', 'manifest', 'unsearchable-parent', { findings: [misplaced('hard')], projected: 1 }],
  ['external', 'policy', 'normal', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],
  ['external', 'policy', 'unsearchable-parent', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],

  ['dangling-internal', 'leaf', 'normal', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  [
    'dangling-internal',
    'leaf',
    'unsearchable-parent',
    { findings: [hard(NOT_A_FILE)], projected: 0 },
  ],
  ['dangling-internal', 'intermediate', 'normal', { findings: [hard(DANGLING_DIR)], projected: 0 }],
  [
    'dangling-internal',
    'intermediate',
    'unsearchable-parent',
    { findings: [hard(DANGLING_DIR)], projected: 0 },
  ],
  [
    'dangling-internal',
    'skills-root',
    'normal',
    { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 },
  ],
  [
    'dangling-internal',
    'skills-root',
    'unsearchable-parent',
    { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 },
  ],
  // Dangling inside the plugin, the manifest leads nowhere and names nothing, as a missing one.
  ['dangling-internal', 'manifest', 'normal', { findings: [misplaced('soft')], projected: 1 }],
  [
    'dangling-internal',
    'manifest',
    'unsearchable-parent',
    { findings: [misplaced('soft')], projected: 1 },
  ],
  ['dangling-internal', 'policy', 'normal', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],
  [
    'dangling-internal',
    'policy',
    'unsearchable-parent',
    { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] },
  ],

  ['dangling-external', 'leaf', 'normal', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  [
    'dangling-external',
    'leaf',
    'unsearchable-parent',
    { findings: [hard(NOT_A_FILE)], projected: 0 },
  ],
  ['dangling-external', 'intermediate', 'normal', { findings: [hard(DANGLING_DIR)], projected: 0 }],
  [
    'dangling-external',
    'intermediate',
    'unsearchable-parent',
    { findings: [hard(DANGLING_DIR)], projected: 0 },
  ],
  [
    'dangling-external',
    'skills-root',
    'normal',
    { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 },
  ],
  [
    'dangling-external',
    'skills-root',
    'unsearchable-parent',
    { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 },
  ],
  // Dangling outside the plugin, it is a link pointing outside: it counts as naming every directory.
  ['dangling-external', 'manifest', 'normal', { findings: [misplaced('hard')], projected: 1 }],
  [
    'dangling-external',
    'manifest',
    'unsearchable-parent',
    { findings: [misplaced('hard')], projected: 1 },
  ],
  ['dangling-external', 'policy', 'normal', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],
  [
    'dangling-external',
    'policy',
    'unsearchable-parent',
    { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] },
  ],

  ['loop', 'leaf', 'normal', { findings: [hard(NOT_A_FILE)], projected: 0 }],
  [
    'loop',
    'leaf',
    'unsearchable-parent',
    { findings: [hard(eacces('skills/deploy/SKILL.md', 'skills/deploy/SKILL.md'))], projected: 0 },
  ],
  ['loop', 'intermediate', 'normal', { findings: [hard(DANGLING_DIR)], projected: 0 }],
  [
    'loop',
    'intermediate',
    'unsearchable-parent',
    { findings: [hard(eacces('skills/deploy/SKILL.md', 'skills/deploy'))], projected: 0 },
  ],
  ['loop', 'skills-root', 'normal', { findings: [hard(SKILLS_UNRESOLVED)], projected: 0 }],
  ['loop', 'skills-root', 'unsearchable-parent', THROWS],
  ['loop', 'manifest', 'normal', { findings: [misplaced('soft')], projected: 1 }],
  ['loop', 'manifest', 'unsearchable-parent', { findings: [misplaced('soft')], projected: 1 }],
  ['loop', 'policy', 'normal', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],
  ['loop', 'policy', 'unsearchable-parent', { ...CLEAN, codex: [hard(POLICY_UNRESOLVED)] }],
];

/** The plugin-relative path at each place, and how to create what belongs there at `dest`. */
const PLACES: Record<Place, { rel: string; create: (dest: string) => void }> = {
  leaf: {
    rel: 'skills/deploy/SKILL.md',
    create: (d) => {
      put(d, SKILL);
    },
  },
  intermediate: {
    rel: 'skills/deploy',
    create: (d) => {
      put(path.join(d, 'SKILL.md'), SKILL);
    },
  },
  'skills-root': {
    rel: 'skills',
    create: (d) => {
      put(path.join(d, 'deploy', 'SKILL.md'), SKILL);
    },
  },
  manifest: {
    rel: '.codex-plugin/plugin.json',
    create: (d) => {
      put(d, MANIFEST);
    },
  },
  policy: {
    rel: 'skills/deploy/agents/openai.yaml',
    create: (d) => {
      put(d, POLICY);
    },
  },
};

function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

let workDir: string;
let pluginDir: string;
let locked: string | undefined;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-parity-'));
  pluginDir = path.join(workDir, 'ops');
  fs.mkdirSync(pluginDir);
  locked = undefined;
});

afterEach(() => {
  if (locked !== undefined) fs.chmodSync(locked, 0o755);
  fs.rmSync(workDir, { recursive: true, force: true });
});

/** Builds the row's plugin and returns the directory that `unsearchable-parent` locks. */
function build(kind: Kind, place: Place): string {
  if (place !== 'leaf' && place !== 'intermediate' && place !== 'skills-root') {
    put(path.join(pluginDir, 'skills/deploy/SKILL.md'), SKILL);
  }
  if (place === 'manifest') put(path.join(pluginDir, 'extra/deploy/SKILL.md'), SKILL);
  const { rel, create } = PLACES[place];
  const link = path.join(pluginDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const name = path.basename(rel);
  const linkTo = (dest: string, relative: boolean) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(relative ? path.relative(path.dirname(link), dest) : dest, link);
    return path.dirname(dest);
  };
  switch (kind) {
    case 'none':
      create(link);
      return path.dirname(link);
    case 'internal':
      create(path.join(pluginDir, 'shared', name));
      return linkTo(path.join(pluginDir, 'shared', name), true);
    case 'external':
      create(path.join(workDir, 'outside', name));
      return linkTo(path.join(workDir, 'outside', name), false);
    case 'dangling-internal':
      return linkTo(path.join(pluginDir, 'shared', `missing-${name}`), true);
    case 'dangling-external':
      return linkTo(path.join(workDir, 'outside', `missing-${name}`), false);
    case 'loop':
      fs.symlinkSync(name, link);
      return path.dirname(link);
  }
}

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'projectPluginForHosts: a link at each place, found as a host would find it',
  () => {
    it.each(ROWS)('%s link at %s, %s', (kind, place, permission, expected) => {
      const lockDir = build(kind, place);
      if (permission === 'unsearchable-parent') {
        fs.chmodSync(lockDir, 0o444);
        locked = lockDir;
      }
      const project = () => projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
      if (expected === THROWS) {
        expect(project).toThrow(/EACCES/);
        return;
      }
      const { hosts, findings } = project();
      const shape = (list: readonly { severity: string; code: string; message: string }[]) =>
        list.map((f) => [f.severity, f.code, f.message]);
      const asMatchers = (list: readonly Expected[]): unknown[][] =>
        list.map(([severity, code, message]): unknown[] => [
          severity,
          code,
          typeof message === 'string' ? message : (expect.stringMatching(message) as unknown),
        ]);
      expect(shape(findings)).toEqual(asMatchers(expected.findings));
      const codex = hosts.find((host) => host.target === 'codex');
      expect(shape(codex?.findings.filter((f) => f.code === UNREADABLE) ?? [])).toEqual(
        asMatchers(expected.codex ?? []),
      );
      for (const host of hosts) expect(host.outcomes).toHaveLength(expected.projected);
    });
  },
);

/**
 * A manifest link whose target steps back out with `..` after a name that is not a searchable
 * directory. The file system stops resolving at that name, inside the plugin, so the link leads
 * nowhere and names no directory, as a missing manifest; read as text, the target would leave the
 * plugin.
 */
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'projectPluginForHosts: a manifest link through `..` stops where the file system stops',
  () => {
    it.each([
      [
        'a regular file',
        'regular',
        [],
        (at: string) => {
          put(at, 'not a directory\n');
        },
      ],
      [
        'an unsearchable directory',
        'locked',
        // The misplaced-skill search reports the directory it cannot search, as it would anywhere.
        [soft(unsearched('locked'))],
        (at: string) => {
          fs.mkdirSync(at);
          fs.chmodSync(at, 0o000);
          locked = at;
        },
      ],
    ])('through %s', (_label, name, alsoFound, create) => {
      put(path.join(pluginDir, 'skills/deploy/SKILL.md'), SKILL);
      put(path.join(pluginDir, 'extra/deploy/SKILL.md'), SKILL);
      fs.mkdirSync(path.join(pluginDir, '.codex-plugin'));
      fs.symlinkSync(
        `../${name}/../../missing/plugin.json`,
        path.join(pluginDir, '.codex-plugin', 'plugin.json'),
      );
      create(path.join(pluginDir, name));
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
      expect(findings.map((f) => [f.severity, f.code, f.message])).toEqual([
        ...alsoFound,
        misplaced('soft'),
      ]);
    });
  },
);
