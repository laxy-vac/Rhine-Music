import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { attachWindowAspect } from "../desktop/window-aspect.mjs";

const normal = { x: 30, y: 50, width: 1650, height: 928 };
const screenBounds = { x: 0, y: 0, width: 1707, height: 960 };

function fixture(t) {
  const win = Object.assign(new EventEmitter(), {
    bounds: { ...normal }, mode: "window", changes: [], minima: [],
    isFullScreen() { return this.mode === "fullscreen"; },
    isMaximized() { return this.mode === "maximized"; },
    isMinimized() { return this.mode === "minimized"; },
    isDestroyed() { return this.mode === "closed"; },
    getBounds() { return { ...this.bounds }; },
    getContentSize() { return [this.bounds.width, this.bounds.height]; },
    setBounds(bounds) { this.changes.push(bounds); this.bounds = bounds; },
    setMinimumSize(w, h) { this.minima.push([w, h]); },
    setAspectRatio(value) { this.ratio = value; },
  });
  const screen = { getDisplayMatching: () => ({ workArea: { ...screenBounds, height: 928 } }) };
  const controller = attachWindowAspect(win, { screen, initialAspect: "16:9" });
  t.after(() => controller.destroy());
  win.bounds = { ...screenBounds };
  win.mode = "fullscreen";
  controller.set("16:10");
  win.changes.length = win.minima.length = 0;
  return { win, controller };
}

test("fullscreen change uses restored DIPs, not the fullscreen event's stale state", async t => {
  const { win } = fixture(t);
  win.emit("leave-full-screen");
  win.mode = "window";
  win.emit("restore"); // state is current, but the native bounds are still stale
  assert.equal(win.changes.length, 0);
  win.bounds = { ...normal };
  await nextTurn();
  assert.deepEqual(win.changes, [{ x: 113, y: 0, width: 1485, height: 928 }]);
  assert.deepEqual(win.minima, [[700, 438]]);
  assert.equal(win.ratio, 1.6);
});

test("a maximized return waits for unmaximize and uses the last requested ratio", async t => {
  const { win, controller } = fixture(t);
  controller.set("4:3");
  win.emit("leave-full-screen");
  win.mode = "maximized";
  await nextTurn();
  assert.deepEqual(win.changes, []);
  win.emit("unmaximize");
  win.mode = "window";
  win.bounds = { x: 140, y: 100, width: 1024, height: 576 };
  await nextTurn();
  assert.deepEqual(win.changes, [{ x: 140, y: 4, width: 1024, height: 768 }]);
});

test("unchanged and free aspect preserve the restored window geometry", async t => {
  for (const aspect of ["16:9", "free"]) {
    const { win, controller } = fixture(t);
    controller.set(aspect);
    win.emit("leave-full-screen");
    win.mode = "window";
    win.bounds = { x: 22, y: 16, width: 1200, height: aspect === "free" ? 802 : 675 };
    await nextTurn();
    assert.deepEqual(win.changes, []);
  }
});

test("pending restore does not touch a minimized, re-entered, closed or detached window", async t => {
  for (const mode of ["minimized", "fullscreen", "closed", "detached"]) {
    const { win, controller } = fixture(t);
    win.emit("leave-full-screen");
    win.mode = mode;
    if (mode === "detached") {
      controller.destroy();
      assert.equal(win.eventNames().length, 0);
    }
    await nextTurn();
    assert.deepEqual(win.changes, []);
    assert.deepEqual(win.minima, []);
  }
});
