import { describe, expect, it, vi } from 'vitest';
import { proofread } from '../proofread';

const reply = (content: string) => ({
  choices: [{ finish_reason: 'stop', message: { content } }],
});
function binding(answer: unknown) {
  return { run: vi.fn().mockResolvedValue(answer) } as unknown as Ai;
}
const typo = { before: '재밋었다', after: '재밌었다' };
const spacing = { before: '읽고싶다', after: '읽고 싶다' };
const text = '  재밋었다.\n다시 읽고싶다.  ';

describe('proofread', () => {
  it('reconstructs from unique original spans, preserving all other characters', async () => {
    const ai = binding(reply(JSON.stringify({ changes: [spacing, typo] })));
    expect(await proofread(ai, text)).toEqual({
      changes: [typo, spacing],
      suggested: '  재밌었다.\n다시 읽고 싶다.  ',
    });
    expect(ai.run).toHaveBeenCalledWith(
      '@cf/qwen/qwen3.8-27b',
      expect.objectContaining({
        messages: [
          expect.objectContaining({ role: 'system' }),
          { role: 'user', content: JSON.stringify({ note: text }) },
        ],
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
  it.each([
    ['좋다', [{ before: '좋다', after: '싫다' }]],
    [text, [typo, typo]],
    [text, [typo, { before: '밋었다', after: '밌었다' }]],
    [text, [spacing, { before: '없는말', after: '없는 말' }]],
    [text, [{ before: '다시', after: '반드시' }]],
    [text, [{ before: '다시', after: '<b>다시</b>' }]],
    ['재밋었다 재밋었다', [typo]],
    ['“재밋었다”', [typo]],
    [text, [{ before: '다시', after: '다시' }]],
    [text, []],
  ] as const)(
    'drops unsafe, ambiguous or empty corrections %#',
    async (source, changes) => {
      expect(
        await proofread(binding(reply(JSON.stringify({ changes }))), source),
      ).toBeNull();
    },
  );
  it.each([
    {},
    reply('not json'),
    reply('{"changes":true}'),
    { choices: [{ message: { content: '{}' }, finish_reason: 'length' }] },
  ])('ignores invalid output %#', async (answer) => {
    expect(await proofread(binding(answer), text)).toBeNull();
  });
  it('absorbs inference failures without logging the note', async () => {
    const run = vi.fn().mockRejectedValue(new Error(text));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await proofread({ run } as unknown as Ai, text)).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
