import assert from 'node:assert/strict';
import test from 'node:test';
import { attachCloseButtonOnlyDialog } from './close-button-dialog.ts';

class Dialog extends EventTarget {
  attributes = new Map();
  setAttribute(name, value) { this.attributes.set(name, value); }
}
const key = value => Object.assign(new Event('keydown', { cancelable: true }), { key: value });

test('each native dialog prevents cancel and Escape without blocking other keys', () => {
  for (const node of [new Dialog(), new Dialog()]) {
    attachCloseButtonOnlyDialog(node);
    assert.equal(node.attributes.get('closedby'), 'none');
    const cancel = new Event('cancel', { cancelable: true });
    node.dispatchEvent(cancel);
    assert.equal(cancel.defaultPrevented, true);
    const escape = key('Escape'); node.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, true);
    const enter = key('Enter'); node.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, false);
  }
});

test('dialog listeners are removed on unmount', () => {
  const node = new Dialog();
  const cleanup = attachCloseButtonOnlyDialog(node); cleanup();
  const cancel = new Event('cancel', { cancelable: true }); node.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, false);
  const escape = key('Escape'); node.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, false);
});
