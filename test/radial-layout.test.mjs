import test from "node:test";
import assert from "node:assert/strict";
import {
  layoutRadialItems,
  getViewportTransform,
  transformPoint,
  inverseTransformPoint,
  hitTestRadialItems
} from "../web/radial-layout.js";

const approx = (actual, expected, epsilon = 1e-9) => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`
  );
};

const itemsOf = (count) => Array.from({ length: count }, (_, index) => ({ id: `work-${index}` }));

test("empty and single-item libraries have stable definitions", () => {
  assert.deepEqual(layoutRadialItems([]), []);
  assert.deepEqual(layoutRadialItems([], { ringCount: 4, cardWidth: 200 }), []);

  const singleInput = Object.freeze([{ id: "solo", extra: "ignored" }]);
  const single = layoutRadialItems(singleInput);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], {
    id: "r0:i0:solo",
    sourceId: "solo",
    x: 0,
    y: 0,
    width: 160,
    height: 120,
    rotation: 0,
    ring: 0,
    index: 0
  });

  const repeated = layoutRadialItems(singleInput, { ringCount: 3 });
  assert.equal(repeated.length, 19);
  assert.equal(new Set(repeated.map((item) => item.id)).size, 19);
  assert.equal(repeated.filter((item) => item.ring === 0).length, 1);
  assert.deepEqual(repeated[0], single[0]);
  assert.ok(repeated.slice(1).every((item) => item.sourceId === "solo" && item.ring > 0));
});

test("same input and options produce identical coordinates without screen state", () => {
  const input = Object.freeze(itemsOf(4).map((item) => Object.freeze(item)));
  const options = Object.freeze({ ringCount: 3 });
  const first = layoutRadialItems(input, options);
  const second = layoutRadialItems(input, options);

  assert.deepEqual(second, first);
  assert.equal(first.length, 19);
  assert.deepEqual(
    first.map((item) => item.sourceId),
    Array.from({ length: 19 }, (_, ordinal) => `work-${ordinal % 4}`)
  );
  assert.ok(first.every((item) => item.width === 160 && item.height === 120));
  assert.equal(first[0].sourceId, "work-0");
  assert.deepEqual([first[0].x, first[0].y, first[0].rotation], [0, 0, 0]);
});

test("center focus stays put when items are added and outer rings repeat", () => {
  const seven = layoutRadialItems(itemsOf(7));
  const eight = layoutRadialItems(itemsOf(8));

  assert.equal(seven.length, 7);
  assert.equal(eight.length, 19);
  assert.deepEqual(eight.slice(0, seven.length), seven);
  assert.deepEqual(eight[0], seven[0]);
  assert.equal(eight[0].ring, 0);
  assert.equal(eight[0].index, 0);
  assert.equal(eight[0].sourceId, "work-0");
  assert.deepEqual([eight[0].x, eight[0].y], [0, 0]);
  assert.ok(eight.slice(1).every((item) => item.ring > 0));
  assert.equal(new Set(eight.map((item) => item.id)).size, eight.length);

  const small = layoutRadialItems(itemsOf(4), { ringCount: 2 });
  const extended = layoutRadialItems(itemsOf(4), { ringCount: 4 });
  assert.equal(small.length, 7);
  assert.equal(extended.length, 37);
  assert.deepEqual(extended.slice(0, small.length), small);
  assert.deepEqual(
    extended.map((item) => item.sourceId),
    Array.from({ length: 37 }, (_, ordinal) => `work-${ordinal % 4}`)
  );
  assert.deepEqual(new Set(extended.map((item) => item.ring)), new Set([0, 1, 2, 3]));
});

test("default ring spacing keeps every rotated card boundary separate", () => {
  const laidOut = layoutRadialItems(itemsOf(20));
  assert.equal(laidOut.length, 37);
  const minimumCenterDistance = Math.hypot(160, 120) + 40;

  for (let left = 0; left < laidOut.length; left += 1) {
    for (let right = left + 1; right < laidOut.length; right += 1) {
      const a = laidOut[left];
      const b = laidOut[right];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(
        distance >= minimumCenterDistance - 1e-8,
        `${a.id} and ${b.id} are only ${distance} apart`
      );
    }
  }

  for (const item of laidOut) {
    if (item.ring === 0) continue;
    approx(Math.hypot(item.x, item.y), item.ring * minimumCenterDistance, 1e-8);
  }
});

test("viewport pan and zoom transforms are valid and reversible", () => {
  const identity = getViewportTransform();
  assert.deepEqual(identity, { scale: 1, offsetX: 0, offsetY: 0 });
  const point = { x: 12.5, y: -8.25 };
  assert.deepEqual(transformPoint(point, identity), point);
  assert.deepEqual(inverseTransformPoint(point, identity), point);

  for (const scale of [0.25, 1, 1.75, 4]) {
    const transform = getViewportTransform({ scale, offsetX: 123.5, offsetY: -42.75 });
    const canvasPoint = { x: 12.5, y: -8.25 };
    const screenPoint = transformPoint(canvasPoint, transform);
    assert.deepEqual(screenPoint, {
      x: canvasPoint.x * scale + 123.5,
      y: canvasPoint.y * scale - 42.75
    });
    const roundTrip = inverseTransformPoint(screenPoint, transform);
    approx(roundTrip.x, canvasPoint.x);
    approx(roundTrip.y, canvasPoint.y);

    const screenTarget = { x: -310.125, y: 288.5 };
    const canvasTarget = inverseTransformPoint(screenTarget, transform);
    const screenAgain = transformPoint(canvasTarget, transform);
    approx(screenAgain.x, screenTarget.x);
    approx(screenAgain.y, screenTarget.y);
  }
});

test("hit testing uses rotated canvas rectangles with clear inclusive boundaries", () => {
  const laidOut = layoutRadialItems(itemsOf(2), { ringCount: 2 });
  const rotated = laidOut.find((item) => item.ring === 1 && item.index === 1);
  assert.ok(rotated);
  assert.equal(rotated.rotation, 60);

  const localToCanvas = (item, localX, localY) => {
    const radians = (item.rotation * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    return {
      x: item.x + localX * cos - localY * sin,
      y: item.y + localX * sin + localY * cos
    };
  };

  for (const item of laidOut) {
    assert.equal(hitTestRadialItems({ x: item.x, y: item.y }, laidOut)?.id, item.id);
  }

  const nearCorner = localToCanvas(rotated, 79, 59);
  assert.equal(hitTestRadialItems(nearCorner, laidOut)?.id, rotated.id);

  const boundary = localToCanvas(rotated, 80, 0);
  assert.equal(hitTestRadialItems(boundary, laidOut)?.id, rotated.id);
  const outside = localToCanvas(rotated, 80.01, 0);
  assert.equal(hitTestRadialItems(outside, laidOut), null);

  const unrotatedBoxFalsePositive = {
    x: rotated.x + 70,
    y: rotated.y + 55
  };
  assert.ok(Math.abs(unrotatedBoxFalsePositive.x - rotated.x) <= 80);
  assert.ok(Math.abs(unrotatedBoxFalsePositive.y - rotated.y) <= 60);
  assert.equal(hitTestRadialItems(unrotatedBoxFalsePositive, laidOut), null);

  const transform = getViewportTransform({ scale: 1.5, offsetX: 40, offsetY: -25 });
  const center = laidOut[0];
  const screenHit = transformPoint({ x: center.x, y: center.y }, transform);
  const canvasHit = inverseTransformPoint(screenHit, transform);
  assert.equal(hitTestRadialItems(canvasHit, laidOut)?.sourceId, center.sourceId);
  assert.equal(hitTestRadialItems({ x: 100000, y: 100000 }, laidOut), null);
  assert.equal(hitTestRadialItems({ x: 0, y: 0 }, []), null);
});

test("sparse item arrays are rejected instead of producing undefined sources", () => {
  assert.throws(() => layoutRadialItems(new Array(1)), TypeError);

  const trailingHole = [{ id: "work-0" }];
  trailingHole.length = 2;
  assert.throws(() => layoutRadialItems(trailingHole), TypeError);
});

test("ringCount rejects null while omission remains automatic", () => {
  assert.throws(() => layoutRadialItems([{ id: "solo" }], { ringCount: null }), RangeError);
  assert.equal(layoutRadialItems([{ id: "solo" }]).length, 1);
});

test("dimensions that overflow ring geometry are rejected", () => {
  assert.throws(
    () => layoutRadialItems(
      [{ id: "work-0" }, { id: "work-1" }],
      { cardWidth: Number.MAX_VALUE, cardHeight: Number.MAX_VALUE, ringCount: 2 }
    ),
    RangeError
  );
});
