import * as T from 'three';
import { OBB } from 'three/addons/math/OBB.js';

function eachTriangle(geometry, matrix, visit) {
  const p = geometry.getAttribute('position'), ix = geometry.index;
  const vertex = i => new T.Vector3().fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(matrix);
  for (let i = 0; i < (ix?.count ?? p.count); i += 3)
    visit(new T.Triangle(vertex(i), vertex(i + 1), vertex(i + 2)));
}

function rackParts(rack) {
  const result = [];
  rack.updateMatrixWorld(true);
  rack.traverseVisible(mesh => {
    if (!mesh.isMesh) return;
    for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
      const matrix = new T.Matrix4();
      if (mesh.isInstancedMesh) mesh.getMatrixAt(i, matrix);
      matrix.premultiply(mesh.matrixWorld);
      if (Math.abs(matrix.determinant()) < 1e-9) continue;
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox.clone().applyMatrix4(matrix);
      result.push({ name: mesh.name, matrix, bounds, mesh });
    }
  });
  return result;
}

function orientedBox(box, matrix, pad) {
  const obb = new OBB().fromBox3(box);
  obb.halfSize.addScalar(pad);
  obb.center.applyMatrix4(matrix);
  obb.rotation.setFromMatrix4(matrix);
  return obb;
}

/** Test full local GLB envelopes, never centers or alpha. Remove the common
 * rigid orbit before sweeping; the remaining pitch goes into the support
 * bounds. Confirm close pairs with SAT and test the folded rail's actual
 * triangles: its lower flange extends inboard underneath the case. */
export function clearanceProbe(fixture, box, gap = .005) {
  let slots, parts;
  const rackInverse = new T.Matrix4(), expanded = new T.Box3();
  const order = fixture.bodies.slice();
  for (const body of order) {
    body.local = new T.Matrix4(); body.previous = new T.Box3(); body.swept = new T.Box3();
  }
  return frame => {
    if (!parts || slots !== frame.slots) { slots = frame.slots; parts = rackParts(fixture.rack); }
    rackInverse.copy(frame.rig.matrix).invert();
    let floor = Infinity, pair = Infinity, pairHit, rackHit, sweptHit;
    for (const body of order) {
      body.local.multiplyMatrices(rackInverse, body.matrix);
      body.previous.copy(body.bounds);
      const bounds = body.bounds.copy(box).applyMatrix4(body.local);
      if (body.previous.isEmpty()) body.previous.copy(bounds);
      const swept = body.swept.copy(body.previous).union(bounds);
      floor = Math.min(floor, bounds.min.y + frame.rig.matrix.elements[13] - frame.groundY);
      if (swept.min.y >= fixture.bounds.max.y + gap || rackHit) continue;
      expanded.copy(swept).expandByScalar(gap);
      for (const part of parts) {
        if (!expanded.intersectsBox(part.bounds)) continue;
        if (!part.triangles) {
          part.triangles = [];
          eachTriangle(part.mesh.geometry, part.matrix, t => part.triangles.push(t));
        }
        if (part.triangles.some(t => expanded.intersectsTriangle(t))) {
          rackHit = { body, part };
          break;
        }
      }
    }
    order.sort((a, b) => a.swept.min.z - b.swept.min.z);
    for (let i = 0; i < order.length; i++) {
      const a = order[i], x = a.bounds;
      for (let j = i + 1; j < order.length; j++) {
        const b = order[j], y = b.bounds;
        if (b.swept.min.z - a.swept.max.z >= Math.max(pair, gap)) break;
        // Check for tunnelling as well as intersections. A common signed
        // separating axis at both ends separates the full linear chord of
        // those two envelopes in the rotating frame, not just the endpoints.
        const p = a.previous, q = b.previous;
        const shared = Math.max(Math.min(y.min.x - x.max.x, q.min.x - p.max.x), Math.min(x.min.x - y.max.x, p.min.x - q.max.x),
          Math.min(y.min.y - x.max.y, q.min.y - p.max.y), Math.min(x.min.y - y.max.y, p.min.y - q.max.y),
          Math.min(y.min.z - x.max.z, q.min.z - p.max.z), Math.min(x.min.z - y.max.z, p.min.z - q.max.z));
        if (shared < gap) sweptHit = [a, b];
        const separation = Math.max(y.min.z - x.max.z, x.min.z - y.max.z,
          y.min.x - x.max.x, x.min.x - y.max.x, y.min.y - x.max.y, x.min.y - y.max.y);
        if (separation >= pair) continue;
        if (separation < gap && !orientedBox(box, a.local, gap / 2).intersectsOBB(orientedBox(box, b.local, gap / 2))) continue;
        pair = separation;
        if (pair < gap) pairHit = [a, b];
      }
    }
    return { floor, pair, pairHit, rackHit, sweptHit };
  };
}
