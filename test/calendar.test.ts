import test from 'node:test';
import assert from 'node:assert';
import { mergeEvents } from '../src/calendar';

const event = (over: Record<string, unknown> = {}) => ({
  calendarId: 'a', uid: null, title: 'Standup', begin: 100, end: 200, allDay: false, location: '', ...over,
});

test('merges copies across calendars', () => {
  const merged = mergeEvents([event(), event({ calendarId: 'b', title: '  standup ' })]);
  assert.strictEqual(merged.length, 1);
  assert.deepStrictEqual(merged[0].calendarIds, ['a', 'b']);
});

test('merges by UID even when titles differ', () => {
  assert.strictEqual(mergeEvents([event({ uid: 'x' }), event({ uid: 'x', calendarId: 'b', title: 'Busy' })]).length, 1);
});

test('keeps genuinely different events', () => {
  assert.strictEqual(mergeEvents([event(), event()]).length, 2); // same calendar
  assert.strictEqual(mergeEvents([event(), event({ calendarId: 'b', end: 300 })]).length, 2);
  assert.strictEqual(mergeEvents([event({ uid: 'x' }), event({ uid: 'x', begin: 900, end: 999 })]).length, 2);
  assert.strictEqual(mergeEvents([event({ title: '' }), event({ title: '', calendarId: 'b' })]).length, 2);
});
