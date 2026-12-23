import * as THREE from "three";

/** How long the air stays marked behind the blade (s). */
const TRAIL_SECONDS = 0.11;
/** Places the blade is remembered at, and how far apart in time (s): a cut is over in four frames, too few to draw it by. */
const PLACES = 48, APART = 0.0026;
/** How far down the blade the mark begins (0 the hold .. 1 the tip). */
const FROM = 0.28;

/**
 * The swath a blade leaves in the air: a pale sheet, bright along the line the tip drew and fading
 * down the blade and with time. One unlit strip, allocated on the first visible cut.
 */
export class BladeTrail {
  private positions = new Float32Array(PLACES * 6);
  private colors = new Uint8Array(PLACES * 8).fill(255);
  private times = new Float64Array(PLACES);
  private count = 0;
  private mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    color: 0xe6f0f6, vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false,
  }));
  private inner = new THREE.Vector3();
  private outer = new THREE.Vector3();
  private lastInner = new THREE.Vector3();
  private lastOuter = new THREE.Vector3();
  private lastAge = 0;
  private inverse = new THREE.Quaternion();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private c = new THREE.Vector3();

  constructor(parent: THREE.Object3D) {
    const geometry = this.mesh.geometry;
    geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("color", new THREE.BufferAttribute(this.colors, 4, true).setUsage(THREE.DynamicDrawUsage));
    const indices: number[] = [];
    for (let i = 0; i < (PLACES - 1) * 2; i += 2) indices.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    geometry.setIndex(indices);
    this.mesh.frustumCulled = false;
    parent.add(this.mesh);
    this.reset();
  }

  reset() {
    this.count = 0;
    this.mesh.visible = false;
  }

  /**
   * `base` and `tip` of the blade in the world, `age` of the cut (s). In first person the marks move with
   * the eye, and `along` says where the blade was between frames, in the eye's own space.
   */
  update(base: THREE.Vector3, tip: THREE.Vector3, age: number, camera?: { eye?: THREE.Vector3; view?: THREE.Quaternion }, along?: (age: number, base: THREE.Vector3, tip: THREE.Vector3) => void) {
    if (this.count && age === this.lastAge) return;
    if (this.count && age < this.lastAge) this.reset();
    this.inner.lerpVectors(base, tip, FROM);
    this.outer.copy(tip);
    if (camera?.eye && camera.view) {
      this.mesh.position.copy(camera.eye);
      this.mesh.quaternion.copy(camera.view);
      this.inverse.copy(camera.view).invert();
      this.inner.sub(camera.eye).applyQuaternion(this.inverse);
      this.outer.sub(camera.eye).applyQuaternion(this.inverse);
    }
    if (!this.count) this.place(this.inner, this.outer, age);
    else {
      const steps = Math.min(PLACES / 2, Math.ceil((age - this.lastAge) / APART));
      const swung = this.outer.distanceTo(this.inner), before = this.lastOuter.distanceTo(this.lastInner);
      for (let i = 1; i <= steps; i++) {
        const k = i / steps, at = this.lastAge + (age - this.lastAge) * k;
        if (along && camera) {
          along(at, this.a, this.b);
          this.a.lerp(this.b, FROM);
        } else {
          // Unknown, it swung round: its length is kept, so the edge comes out curved.
          this.a.lerpVectors(this.lastInner, this.inner, k);
          this.b.subVectors(this.lastOuter, this.lastInner).lerp(this.c.subVectors(this.outer, this.inner), k).setLength(THREE.MathUtils.lerp(before, swung, k)).add(this.a);
        }
        this.place(this.a, this.b, at);
      }
    }
    this.lastInner.copy(this.inner);
    this.lastOuter.copy(this.outer);
    this.lastAge = age;
    let speed = 0;
    for (let i = 0; i < this.count; i++) {
      const left = Math.max(0, 1 - (age - this.times[i]) / TRAIL_SECONDS);
      // Only fast steel marks the air: how far the tip came since the place before.
      if (i > 0) speed = Math.hypot(this.positions[i * 6 + 3] - this.positions[i * 6 - 3], this.positions[i * 6 + 4] - this.positions[i * 6 - 2], this.positions[i * 6 + 5] - this.positions[i * 6 - 1])
        / Math.max(1e-4, this.times[i] - this.times[i - 1]);
      const bright = left * left * THREE.MathUtils.smoothstep(speed, 4, 14);
      this.colors[i * 8 + 3] = 0;
      this.colors[i * 8 + 7] = Math.round(205 * bright);
    }
    this.mesh.visible = this.count > 1;
    this.mesh.geometry.setDrawRange(0, (this.count - 1) * 6);
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.color.needsUpdate = true;
  }

  private place(inner: THREE.Vector3, outer: THREE.Vector3, at: number) {
    if (this.count === PLACES) {
      this.times.copyWithin(0, 1);
      this.positions.copyWithin(0, 6);
      this.count--;
    }
    inner.toArray(this.positions, this.count * 6);
    outer.toArray(this.positions, this.count * 6 + 3);
    this.times[this.count++] = at;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
