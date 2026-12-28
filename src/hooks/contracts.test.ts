/** Contract schemas implement the handler protocol in unified-model section 6.7. */
import { Validator } from '@cfworker/json-schema';
import type { Schema } from '@cfworker/json-schema';
import { describe, expect, it } from 'vitest';
import answer from './answer.schema.json' with { type: 'json' };
import event from './event.schema.json' with { type: 'json' };

const eventValidator = new Validator(event as Schema, '2020-12');
const answerValidator = new Validator(answer as Schema, '2020-12');

describe('handler contract schemas', () => {
  it('requires tool fields only for a before-tool event', () => {
    const base = { version: 1, host: 'codex', moment: 'session-start', session: 's', cwd: '/tmp' };
    expect(eventValidator.validate(base).valid).toBe(true);
    expect(eventValidator.validate({ ...base, moment: 'before-tool' }).valid).toBe(false);
    expect(
      eventValidator.validate({
        ...base,
        moment: 'before-tool',
        tool: 'shell',
        nativeTool: 'Bash',
        input: {},
      }).valid,
    ).toBe(true);
    expect(eventValidator.validate({ ...base, version: 2 }).valid).toBe(false);
  });
  it('allows unknown answer fields but rejects invalid known fields', () => {
    expect(answerValidator.validate({}).valid).toBe(true);
    expect(answerValidator.validate({ decision: 'block', reason: 'No', extra: true }).valid).toBe(
      true,
    );
    expect(answerValidator.validate({ decision: 'ask' }).valid).toBe(false);
    expect(answerValidator.validate({ context: 10 }).valid).toBe(false);
  });
});
