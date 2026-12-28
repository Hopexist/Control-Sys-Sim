import { describe, expect, it } from 'vitest';
import { Before } from '../../src/ui/before';

describe('the result from before the latest change', () => {
  it('treats one drag as one change, and keeps what came before it', () => {
    const b = new Before<string>();
    expect(b.next('plant', '1', 'A', 0)).toBe(null);
    expect([b.next('plant', '2', 'B', 5000), b.next('plant', '3', 'C', 5100), b.next('plant', '4', 'D', 5700)]).toEqual(['A', 'A', 'A']);
    expect(b.next('plant', '5', 'E', 9000)).toBe('D');
  });
  it('keeps it when nothing changes, and compares an undo with what it undid', () => {
    const b = new Before<string>();
    b.next('plant', '1', 'A', 0);
    b.next('plant', '2', 'B', 5000);
    expect(b.next('plant', '2', 'B', 9000)).toBe('A');
    expect(b.next('plant', '1', 'A', 9100)).toBe('B');
  });
  it('hides it when a drag ends where it began', () => {
    const b = new Before<string>();
    b.next('plant', '1', 'A', 0);
    b.next('plant', '2', 'B', 5000);
    expect(b.next('plant', '1', 'A', 5100)).toBe(null);
  });
  it('forgets it with a new plant, and never returns a result marked as useless', () => {
    const b = new Before<string>();
    b.next('plant', '1', 'A', 0);
    b.next('plant', '2', null, 5000);
    expect(b.next('plant', '3', 'C', 9000)).toBe(null);
    expect(b.next('other', '4', 'D', 13000)).toBe(null);
    expect(b.next('other', '5', 'E', 17000)).toBe('D');
  });
});
