import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setupTerminalLighting } from '../src/terminal-lighting.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (/\/(?:editable-range-controls|music-workspace)\.ts$/.test(context.parentURL) && name.startsWith('./')) name += '.ts';
    return next(name, context);
  },
});
const { setupEditableRanges } = await import('../src/editable-range-controls.ts');
const { watchPanelDepth } = await import('../src/music-workspace.ts');
hooks.deregister();

// Deliver explicit mutation batches to the real controllers. This fixture only
// models the selectors below; it measures DOM calls, not Chromium paint or FPS.
function fixture(t) {
  const frames = new Set();
  const observers = [];
  class Observer {
    targets = new Map();
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(node, options) { this.targets.set(node, options); }
    disconnect() { this.targets.clear(); }
  }
  class Node extends EventTarget {
    children = [];
    dataset = {};
    attrs = new Map();
    reads = 0;
    scans = 0;
    style = {
      props: new Map(), writes: 0,
      setProperty(key, value, priority = '') { ++this.writes; this.props.set(key, { value, priority }); },
      getPropertyValue(key) { return this.props.get(key)?.value ?? ''; },
      getPropertyPriority(key) { return this.props.get(key)?.priority ?? ''; },
      removeProperty(key) { this.props.delete(key); },
    };
    constructor(tag, id = '', className = '') { super(); Object.assign(this, { tag, id, className }); }
    get ownerDocument() { return doc; }
    get isConnected() { return root.contains(this); }
    get firstElementChild() { return this.children[0]; }
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    hasAttribute(name) { return this.attrs.has(name); }
    toggleAttribute(name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); }
    setAttribute(name, value) { this.attrs.set(name, value); }
    removeAttribute(name) { this.attrs.delete(name); }
    contains(node) { return this === node || !!node?.parentElement && this.contains(node.parentElement); }
    append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
    remove() {
      if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
      this.parentElement = null;
    }
    insertAdjacentElement(where, node) {
      const list = this.parentElement.children;
      list.splice(list.indexOf(this) + Number(where === 'afterend'), 0, node);
      node.parentElement = this.parentElement;
    }
    replaceWith(node) { this.insertAdjacentElement('beforebegin', node); this.remove(); }
    focus() { doc.activeElement = this; }
    select() {}
    setCustomValidity(value) { this.validationMessage = value; }
    getBoundingClientRect() {
      ++this.reads;
      return { left: 0, top: 0, width: 1000, height: 1000 };
    }
    matches(selector) {
      const popup = /^:is\((.*)\):not\(\[hidden\]\)(, :popover-open)?$/.exec(selector);
      if (popup) return this.matches(popup[1]) && !this.hasAttribute('hidden') || !!popup[2] && this.open;
      return selector.split(/,\s*/).some(s => {
        if (s === this.tag || s === `#${this.id}` || this.className.split(' ').some(k => s === `.${k}`)) return true;
        if (s === '[hidden]' || s === '[inert]' || s === '[data-material-part]') return this.attrs.has(s.slice(1, -1));
        if (s === ':disabled') return this.disabled;
        if (s === ':hover' || s === `${this.tag}:hover`) return this.hover;
        if (s === 'input[type="range"]') return this.tag === 'input' && this.type === 'range';
        if (s === '.lyrics-line.is-active' || s === '#music-lyrics-page .lyrics-line.is-active')
          return this.className === 'lyrics-line is-active' && !!this.closest('#music-lyrics-page');
        if (s === '#playback-toggle[aria-pressed=true]' || s === '#playback-toggle:is([aria-pressed=true]')
          return this.id === 'playback-toggle' && this.getAttribute('aria-pressed') === 'true';
        return false;
      });
    }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); }
    querySelectorAll(selector) {
      ++this.scans;
      const found = [];
      const visit = node => {
        if (node.matches(selector)) found.push(node);
        node.children.forEach(visit);
      };
      this.children.forEach(visit);
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  }
  class Input extends Node {
    type = 'range'; min = '0'; max = '100'; step = '1'; value = '20'; disabled = false;
    constructor(id) { super('input', id); }
    get valueAsNumber() { ++this.reads; return Number(this.value); }
  }
  const root = new Node('main', 'stage', 'music-app');
  root.dataset.design = 'rhine';
  const doc = {
    defaultView: Object.assign(new EventTarget(), { Event, clearTimeout }),
    createElement: tag => tag === 'input' ? new Input() : new Node(tag),
    querySelector: selector => root.querySelector(selector),
  };
  const globals = {
    CSS: { supports: selector => selector === 'selector(:popover-open)' },
    Document: class {}, Element: Node, HTMLElement: Node, HTMLInputElement: Input, HTMLFieldSetElement: class extends Node {},
    MutationObserver: Observer, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    requestAnimationFrame: fn => { frames.add(fn); return fn; }, cancelAnimationFrame: fn => frames.delete(fn),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  function deliver(...batch) {
    for (const observer of observers) {
      const options = observer.targets.get(root);
      if (!options) continue;
      const records = batch.filter(r => r.type !== 'attributes' || options.attributeFilter.includes(r.attributeName));
      if (records.length) observer.callback(records);
    }
  }
  function frame() {
    assert.equal(frames.size, 1);
    const [run] = frames;
    frames.clear(); run();
  }
  return { root, doc, Input, Node, frames, observers, frame, deliver };
}

const attr = (target, attributeName, oldValue = null) => ({ type: 'attributes', target, attributeName, oldValue });
const children = (target, addedNodes = [], removedNodes = []) => ({ type: 'childList', target, addedNodes, removedNodes });

test('popup depth tracks overlapping menus, scrim replacement and native toggles without reacting to reel content', t => {
  const { root, Node, observers, deliver } = fixture(t);
  const panel = new Node('div', 'music-panel-root'), scrim = new Node('div', '', 'music-panel-scrim');
  const menu = new Node('div', '', 'settings-select-menu'), reel = new Node('span'), picker = new Node('section');
  const live = () => root.hasAttribute('data-live-popup');
  menu.setAttribute('hidden', ''); picker.setAttribute('popover', 'auto');
  root.append(panel, menu, reel, picker);
  const toggle = open => {
    picker.open = open;
    const event = new Event('toggle'); Object.defineProperty(event, 'target', { value: picker });
    root.dispatchEvent(event);
  };
  const destroy = watchPanelDepth(root);
  assert.deepEqual(observers[0].targets.get(panel), { childList: true });
  assert.equal(live(), false);
  const before = root.scans;
  deliver(attr(reel, 'hidden'), attr(reel, 'class'), children(reel));
  assert.equal(root.scans, before);
  panel.append(scrim); deliver(children(panel, [scrim])); assert(live());
  menu.removeAttribute('hidden'); deliver(attr(menu, 'hidden'));
  scrim.remove(); deliver(children(panel, [], [scrim])); assert(live());
  toggle(true); menu.setAttribute('hidden', ''); deliver(attr(menu, 'hidden')); assert(live());
  toggle(false); assert.equal(live(), false);
  toggle(true); assert(live()); toggle(false);
  destroy(); assert.equal(observers[0].targets.size, 0);
  toggle(true); assert.equal(live(), false);
});

test('browse text and unlit ruler state do not queue lighting, measure layout or rescan ranges', t => {
  const { root, Node, Input, frame, frames, deliver } = fixture(t);
  const ruler = new Node('button', '', 'music-ruler-slot');
  const title = new Node('h1', 'selection-title');
  const range = new Input();
  root.append(ruler, title, range);
  const ranges = setupEditableRanges(root);
  const lighting = setupTerminalLighting(root);
  lighting.setQuality({ terminalLight: 'full' }); frame();
  const before = [root.scans, root.reads, range.reads];
  for (let i = 0; i < 40; i++) {
    ruler.setAttribute('aria-current', String(i % 2 === 0));
    ruler.setAttribute('aria-pressed', String(i % 2 === 0));
    ruler.setAttribute('disabled', '');
    ruler.setAttribute('class', i % 2 ? 'active' : '');
    const reel = new Node('span'); reel.append(new Node('i'));
    deliver(attr(ruler, 'aria-current'), attr(ruler, 'aria-pressed'), attr(ruler, 'disabled'), attr(ruler, 'class'),
      children(title, [reel], [new Node('span')]), children(title, [{ parentElement: title }]));
  }
  assert.equal(frames.size, 0);
  assert.deepEqual([root.scans, root.reads, range.reads], before);
  ruler.hover = true;
  root.dispatchEvent(new Event('pointerover')); frame();
  assert.equal(ruler.reads, 1);
  ruler.hover = false; ruler.remove(); deliver(children(root, [], [ruler])); frame();
  ranges.destroy(); lighting.destroy();
});

test('lighting retains source weights, modal isolation, lyric state, direction and restoration', t => {
  const { root, Node, frames, frame, deliver } = fixture(t);
  const toggle = new Node('button', 'playback-toggle');
  const lyrics = new Node('section', 'music-lyrics-page');
  const line = new Node('div', '', 'lyrics-line');
  lyrics.append(line); root.append(toggle, lyrics);
  toggle.setAttribute('aria-pressed', 'true');
  toggle.style.setProperty('--terminal-light-x', '7px', 'important');
  const lighting = setupTerminalLighting(root);
  const level = node => node.style.getPropertyValue('--terminal-light-level');
  lighting.setQuality({ terminalLight: 'full' }); frame();
  assert.equal(level(toggle), '0.757');
  assert.equal(toggle.reads, 1, 'state source and receiver share a rect');
  assert.equal(toggle.getAttribute('data-terminal-receiver'), 'control');
  const writes = toggle.style.writes;
  lighting.refresh(); root.dispatchEvent(new Event('scroll')); frame();
  assert.equal(toggle.style.writes, writes);
  lighting.setDirection({ x: 1, y: 0 }); frame();
  assert.equal(toggle.style.getPropertyValue('--terminal-light-x'), '-1.86px');
  line.className = 'lyrics-line is-active'; deliver(attr(line, 'class', 'lyrics-line')); frame();
  assert.equal(level(toggle), '0.780');
  const scrim = new Node('div');
  const panel = new Node('section', '', 'music-panel');
  scrim.append(panel); root.append(scrim); deliver(children(root, [scrim])); frame();
  assert.equal(panel.getAttribute('data-terminal-receiver'), 'surface');
  assert.equal(panel.reads, 1);
  assert.equal(level(panel), '0.138');
  assert.equal(level(toggle), '');
  assert.equal(toggle.style.getPropertyPriority('--terminal-light-x'), 'important');
  scrim.setAttribute('inert', ''); deliver(attr(scrim, 'inert')); frame();
  assert.equal(level(panel), '');
  assert.equal(level(toggle), '0.780');
  scrim.remove(); line.remove(); deliver(children(root, [], [scrim]), children(lyrics, [], [line])); frame();
  assert.equal(level(toggle), '0.757');
  lighting.setQuality({ terminalLight: 'local' }); frame();
  assert.equal(level(toggle), '0.546');
  toggle.disabled = true; toggle.setAttribute('disabled', ''); deliver(attr(toggle, 'disabled')); frame();
  assert.equal(level(toggle), '');
  toggle.disabled = false; toggle.removeAttribute('disabled'); deliver(attr(toggle, 'disabled', '')); frame();
  assert.equal(level(toggle), '0.546');
  const css = readFileSync(new URL('../src/terminal-lighting.css', import.meta.url), 'utf8');
  assert.equal(toggle.style.props.size, 9);
  for (const key of [...toggle.style.props.keys(), '--terminal-receiver-shadow'])
    assert.match(css, new RegExp(`@property ${key}\\s*\\{[^}]*inherits:\\s*false`));
  root.dispatchEvent(new Event('focusin')); lighting.destroy();
  assert.equal(toggle.style.getPropertyValue('--terminal-light-x'), '7px');
  assert.equal(toggle.getAttribute('data-terminal-receiver'), null);
  assert.equal(frames.size, 0);
});

test('range changes stay local; output, numeric editor, disabled and dynamic controls remain live', t => {
  const { root, doc, Node, Input, deliver, observers } = fixture(t);
  const progress = new Input('playback-progress');
  const elapsed = new Node('output', 'playback-elapsed');
  elapsed.setAttribute('aria-hidden', 'false');
  const other = new Input(); other.dataset.editableRange = 'false';
  root.append(progress, elapsed, other);
  const ranges = setupEditableRanges(root);
  const scans = root.scans, otherReads = other.reads;
  const button = root.children[1];
  assert.equal(button.textContent, '0:20');
  assert.equal(elapsed.getAttribute('aria-hidden'), 'true');
  assert.equal(observers[0].targets.get(elapsed).characterData, true);
  progress.value = '72'; deliver(children(elapsed, [{ parentElement: elapsed }]));
  assert.equal(button.textContent, '1:12');
  progress.value = '73'; deliver({ type: 'characterData', target: { parentElement: elapsed }, addedNodes: [], removedNodes: [] });
  assert.equal(button.textContent, '1:13');
  assert.equal(progress.style.getPropertyValue('--range-progress'), '73%');
  assert.equal(other.reads, otherReads);
  const section = new Node('details', '', 'case-editor');
  const range = new Input('mix'); const label = new Node('span'); label.setAttribute('data-material-part', '');
  section.append(range, label); root.append(section); deliver(children(root, [section]));
  const value = section.children[1];
  assert.match(value.getAttribute('aria-label'), /mix/);
  range.value = '55'; deliver(children(label, [{}])); assert.equal(value.textContent, '55');
  range.disabled = true; deliver(attr(range, 'disabled')); assert.equal(value.disabled, true);
  range.disabled = false; range.max = '200'; deliver(attr(range, 'disabled'), attr(range, 'max'));
  assert.equal(value.disabled, false);
  assert.equal(range.style.getPropertyValue('--range-progress'), '27.5%');
  const events = [];
  for (const name of ['input', 'change']) range.addEventListener(name, () => events.push(name));
  value.dispatchEvent(new Event('click'));
  const editor = doc.activeElement;
  assert.equal(editor.type, 'number');
  editor.value = '201'; editor.dispatchEvent(new Event('input'));
  assert.equal(editor.getAttribute('aria-invalid'), 'true');
  editor.value = '80'; editor.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  assert.equal(doc.activeElement, value);
  assert.equal(range.value, '80');
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(range.style.getPropertyValue('--range-progress'), '40%');
  section.remove(); deliver(children(root, [], [section]));
  assert.equal(value.parentElement, null);
  assert.equal(range.style.getPropertyValue('--range-progress'), '');
  assert.equal(root.scans, scans);
  root.append(section); deliver(children(root, [section]));
  assert.equal(section.children[1].textContent, '80');
  ranges.destroy();
  assert.equal(elapsed.hidden, false);
  assert.equal(elapsed.getAttribute('aria-hidden'), 'false');
  assert.equal(progress.style.getPropertyValue('--range-progress'), '');
  assert.equal(observers[0].targets.size, 0);
});
