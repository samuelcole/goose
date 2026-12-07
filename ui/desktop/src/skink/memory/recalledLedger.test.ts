import { afterEach, describe, expect, it } from 'vitest';
import {
  noteRecalled,
  noteTyped,
  recalledTexts,
  resetRecalledLedgerForTests,
  typedTexts,
} from './recalledLedger';

describe('recalledLedger', () => {
  afterEach(() => resetRecalledLedgerForTests());

  it("keeps 40 of the agent's largest recalls before dropping the oldest", () => {
    for (let call = 0; call < 40; call++) {
      noteRecalled(
        's1',
        Array.from({ length: 10 }, (_, i) => `call ${call} memory ${i}`)
      );
    }
    expect(recalledTexts('s1')).toHaveLength(400);
    expect(recalledTexts('s1')).toContain('call 0 memory 0');

    noteRecalled('s1', ['one more']);
    expect(recalledTexts('s1')).not.toContain('call 0 memory 0');
    expect(recalledTexts('s1')).toContain('one more');
  });

  it('still keeps the latest 200 typed messages', () => {
    for (let i = 0; i < 201; i++) noteTyped('s1', `message ${i}`);
    expect(typedTexts('s1')).toHaveLength(200);
    expect(typedTexts('s1')).not.toContain('message 0');
  });
});
