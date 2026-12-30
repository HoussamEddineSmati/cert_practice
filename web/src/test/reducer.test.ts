import { describe, expect, it } from 'vitest';
import { examReducer, initExamState, normalizeAnswer, progressOf } from '../features/exam/reducer.ts';
import { session } from './fixtures.ts';

const start = () => initExamState(session());

describe('exam reducer', () => {
  it('stores answers and treats an empty one as null', () => {
    let state = examReducer(start(), { type: 'answer', questionId: 'q-single', answer: { type: 'choice', optionIds: ['b'] } });
    expect(state.items['q-single']?.answer).toEqual({ type: 'choice', optionIds: ['b'] });
    state = examReducer(state, { type: 'answer', questionId: 'q-single', answer: { type: 'choice', optionIds: [] } });
    expect(state.items['q-single']?.answer).toBeNull();
    expect(normalizeAnswer({ type: 'matching', pairs: {} })).toBeNull();
    expect(normalizeAnswer({ type: 'ordering', order: [] })).toBeNull();
  });

  it('keeps flags apart from answers and reports progress by question number', () => {
    let state = examReducer(start(), { type: 'flag', questionId: 'q-multiple' });
    state = examReducer(state, { type: 'answer', questionId: 'q-single', answer: { type: 'choice', optionIds: ['a'] } });
    expect(progressOf(state)).toEqual({ answered: 1, unanswered: [2, 3], flagged: [2], incomplete: [] });
  });

  it('clamps navigation to the question list', () => {
    let state = examReducer(start(), { type: 'step', by: -1 });
    expect(state.index).toBe(0);
    state = examReducer(state, { type: 'goto', index: 99 });
    expect(state.index).toBe(2);
  });

  it('remembers the open tab of each case study', () => {
    const state = examReducer(start(), { type: 'tab', groupId: 'case-1', section: 2 });
    expect(state.tabs['case-1']).toBe(2);
  });

  it('lets unsaved local changes win over what the server returned', () => {
    const state = initExamState(
      session(),
      { 'q-single': { answer: { type: 'choice', optionIds: ['c'] }, flagged: true }, 'not-in-exam': { answer: null, flagged: true } },
      1,
    );
    expect(state.items['q-single']).toEqual({ answer: { type: 'choice', optionIds: ['c'] }, flagged: true });
    expect(state.items['not-in-exam']).toBeUndefined();
    expect(state.index).toBe(1);
  });
});
