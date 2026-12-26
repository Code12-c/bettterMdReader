import assert from "node:assert/strict";
import test from "node:test";
import { TouchGesture } from "../src/touch.ts";

function point(x: number, y: number, identifier = 1) {
  return { clientX: x, clientY: y, identifier };
}

function start() {
  return new TouchGesture(point(100, 200), 0);
}

test("finger up goes back and finger down goes forward, even on a long swipe", () => {
  assert.equal(start().finish(point(116, 130), 150), -1);
  assert.equal(start().finish(point(90, 700), 450), 1);
});

test("sideways, diagonal and short swipes do not turn pages or count as taps", () => {
  for (const end of [point(0, 210), point(200, 200), point(170, 120), point(60, 260),
    point(100, 245), point(100, 155)]) {
    assert.equal(start().finish(end, 150), undefined);
  }
});

test("a horizontal drag stays reserved for the sidebar even if it ends vertically", () => {
  const gesture = start();
  gesture.move(point(180, 205));
  assert.equal(gesture.finish(point(105, 380), 250), undefined);
});

test("a drag that returns to its origin does not trigger a highlight tap", () => {
  const gesture = start();
  gesture.move(point(100, 300));
  assert.equal(gesture.finish(point(100, 200), 250), undefined);
});

test("a selection blocks page turns but preserves highlight taps", () => {
  const gesture = start();
  gesture.blockTurn();
  assert.equal(gesture.finish(point(100, 110), 750), undefined);
  const tap = start();
  tap.blockTurn();
  assert.equal(tap.finish(point(100, 200), 150), "tap");
});

test("a full-page scrollable block permits a new outward swipe at either edge", () => {
  function swipe(scrollTop: number, dy: number) {
    const gesture = start();
    gesture.reserveScroll(scrollTop, 300);
    return gesture.finish(point(100, 200 + dy), 150);
  }
  assert.equal(swipe(0, 100), 1);
  assert.equal(swipe(0, -100), undefined);
  assert.equal(swipe(300, -100), -1);
  assert.equal(swipe(300, 100), undefined);
  assert.equal(swipe(10, 100), undefined);
  assert.equal(swipe(290, -100), undefined);
});

test("a nested block at its edge still lets its parent scroll", () => {
  const gesture = start();
  gesture.reserveScroll(0, 100);
  gesture.reserveScroll(50, 200);
  assert.equal(gesture.finish(point(100, 320), 200), undefined);
});

test("only a short tap by the original finger can count toward a highlight", () => {
  assert.equal(start().finish(point(108, 196), 200), "tap");
  assert.equal(start().finish(point(100, 200), 301), undefined);
  assert.equal(start().finish(point(100, 200, 2), 150), undefined);
  assert.equal(start().finish(point(100, 300, 2), 150), undefined);
});
