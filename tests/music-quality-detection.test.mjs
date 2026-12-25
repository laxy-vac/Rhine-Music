import assert from "node:assert/strict";
import test from "node:test";
import {
  detectionQuality, detectionTargetFps, isDetectionWave, isStableQualityScenario, parseDetectionResult, recommendQuality,
} from "../src/quality-detection.ts";
import { qualityPresets } from "../src/render-quality.ts";

test("benchmark and apply share independent wave, FPS and resolution without accepting unrelated overrides", () => {
  for (const value of [undefined, null, true, "invalid", ["full"], { wave: "basic" }])
    assert.equal(isDetectionWave(value), false);
  const resolution = { renderResolution: "3840x2160", displayResolution: "1920x1080" };
  for (const wave of ["basic", "reduced", "full"]) {
    assert.equal(isDetectionWave(wave), true);
    for (const [preset, baseline] of Object.entries(qualityPresets)) {
      const settings = { wave, maxFps: 90, lighting: "invalid", resolution: { ...resolution, shadows: -1 } };
      assert.deepEqual(detectionQuality(preset, settings), { ...baseline, ...resolution, maxFps: 90, wave });
    }
  }
});

function measurements(fps) {
  return Object.keys(qualityPresets).map(preset => ({
    preset,
    scenarios: ["matrix", "shelf", "opening", "closing"].map(scenario => ({
      scenario, fps, p95FrameMs: 1000 / fps, slowFramePercent: 0, samples: 90,
    })),
  }));
}

test("idle RAF median respects slow displays, the user cap and the 120 FPS ceiling", () => {
  for (const [hz, cap, expected] of [[59.94, 0, 60], [90, 120, 90], [120, 60, 60], [144, 0, 120], [60, 30, 30]]) {
    const ms = 1000 / hz;
    assert.equal(detectionTargetFps([ms, 95, ms, ms, 2], cap), expected);
  }
  assert.throws(() => detectionTargetFps([16, NaN], 0));
  assert.throws(() => detectionTargetFps([16], 999));
});

test("every preset must include MATRIX, ARRAY and both case directions; failures downgrade independently", () => {
  for (const index of [0, 1, 2, 3]) {
    const results = measurements(120);
    const scenarios = results.at(-1).scenarios;
    scenarios[index].fps = 90;
    assert.equal(recommendQuality(results, 90), "ultra");
    assert.equal(recommendQuality(results, 120), "high");
    scenarios.splice(index, 1);
    assert.equal(recommendQuality(results, 90), null);
  }
  assert.equal(recommendQuality(measurements(60), 90), null);
});

test("stable thresholds track frame budget without relaxing sample or slow-frame requirements", () => {
  for (const target of [30, 60, 90, 120]) {
    const sample = { scenario: "matrix", fps: target - 0.5, p95FrameMs: 1500 / target, slowFramePercent: 5, samples: 60 };
    assert.equal(isStableQualityScenario(sample, target), true);
    for (const fail of [{ samples: 59 }, { fps: target - 0.51 }, { p95FrameMs: sample.p95FrameMs + 0.01 }, { slowFramePercent: 5.01 }])
      assert.equal(isStableQualityScenario({ ...sample, ...fail }, target), false);
  }
});

test("parent rejects invalid targets and scenarios and never trusts a frame's recommendation", () => {
  const data = { effectiveLayout: "shelf", renderBackend: "three-webgl", targetFps: 90,
    recommendation: "ultra", measurements: measurements(60) };
  assert.equal(parseDetectionResult(data, 90).recommendation, null);
  assert.equal(parseDetectionResult(data, 60), undefined);
  for (const targetFps of [0, -1, 121, NaN, "60", undefined])
    assert.equal(parseDetectionResult({ ...data, targetFps }, 0), undefined);
  data.measurements[0].scenarios[0].scenario = "shelf";
  assert.equal(parseDetectionResult(data, 0), undefined);
});
