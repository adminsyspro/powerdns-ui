import assert from 'node:assert';
import { useToastStore, toast, TOAST_DEFAULT_DURATION_MS, TOAST_LIMIT } from '../../src/stores/toast';

const reset = () => useToastStore.setState({ toasts: [] });

// toast() adds an entry with an id, a default variant and the default duration.
reset();
const id = toast({ title: 'Resolver cache flushed', description: 'example.com' });
let list = useToastStore.getState().toasts;
assert.equal(list.length, 1);
assert.equal(list[0].id, id);
assert.equal(list[0].variant, 'default');
assert.equal(list[0].duration, TOAST_DEFAULT_DURATION_MS);
assert.equal(list[0].title, 'Resolver cache flushed');

// Explicit variant, duration and multi-line details are kept.
const id2 = toast({ title: 'Flush failed', variant: 'destructive', duration: 9000, lines: [{ text: 'dns1: ok', ok: true }, { text: 'dns2: timeout', ok: false }] });
list = useToastStore.getState().toasts;
const t2 = list.find((t) => t.id === id2)!;
assert.equal(t2.variant, 'destructive');
assert.equal(t2.duration, 9000);
assert.deepEqual(t2.lines, [{ text: 'dns1: ok', ok: true }, { text: 'dns2: timeout', ok: false }]);

// dismiss removes only that toast.
useToastStore.getState().dismiss(id);
list = useToastStore.getState().toasts;
assert.deepEqual(list.map((t) => t.id), [id2]);

// Unique ids, and at most TOAST_LIMIT kept (oldest dropped).
reset();
const ids = Array.from({ length: TOAST_LIMIT + 2 }, (_, i) => toast({ title: `t${i}` }));
assert.equal(new Set(ids).size, ids.length);
list = useToastStore.getState().toasts;
assert.equal(list.length, TOAST_LIMIT);
assert.equal(list[list.length - 1].title, `t${TOAST_LIMIT + 1}`, 'newest kept');
assert.ok(!list.some((t) => t.title === 't0'), 'oldest dropped');

console.log('toast store: ALL PASSED');
