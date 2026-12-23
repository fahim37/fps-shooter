import * as THREE from "three";
import { GRENADE } from "../../shared/weapons";
import type { GrenadeFlight } from "../../shared/grenade";

/** Most points the line has: a whole fuse of flight steps. */
const MOST = 200;
/** Width of the line on screen (px), through the air and once it has landed. */
const WIDTH = 5, ROLL_WIDTH = 3;
/** It fades in over this much of the way out of the hand (m), so it does not cover the grenade. */
const FADE_FROM = 0.25, FADE_TO = 1.8;
const FLIGHT_COLOR = new THREE.Color("#fff3c4"), ROLL_COLOR = new THREE.Color("#ffcf5e");
const UP = new THREE.Vector3(0, 1, 0), FACE = new THREE.Vector3(0, 0, 1);
const _at = new THREE.Vector3(), _next = new THREE.Vector3(), _way = new THREE.Vector3(), _eye = new THREE.Vector3(), _side = new THREE.Vector3(), _ahead = new THREE.Vector3(), _normal = new THREE.Vector3();

/**
 * The aiming line of a held grenade, like PUBG's: solid through the air to a ring where it lands,
 * thinner where it bounces and rolls on, and the blast radius where the fuse runs out. It is drawn
 * over the world, so it can be read where it passes behind cover.
 */
export class GrenadeArc {
  readonly group = new THREE.Group();
  private position = new THREE.BufferAttribute(new Float32Array(MOST * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  private color = new THREE.BufferAttribute(new Float32Array(MOST * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage);
  private line: THREE.Mesh;
  private landing: THREE.Mesh;
  private blast: THREE.Mesh;
  private burst: THREE.Mesh;
  private edge: THREE.DataTexture;

  constructor() {
    // Across the line: a bright core with a thin dark rim, to stand out on snow and on shadow alike.
    const across = [0, 40, 150, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 150, 40, 0];
    const pixels = new Uint8Array(across.length * 4);
    across.forEach((alpha, i) => {
      const light = i > 3 && i < 12 ? 255 : 40;
      pixels.set([light, light, light, i > 3 && i < 12 ? 255 : alpha * 0.6], i * 4);
    });
    this.edge = new THREE.DataTexture(pixels, across.length, 1);
    this.edge.magFilter = this.edge.minFilter = THREE.LinearFilter;
    this.edge.needsUpdate = true;
    const geometry = new THREE.BufferGeometry(), uv = new Float32Array(MOST * 4), index: number[] = [];
    for (let i = 0; i < MOST; i++) {
      uv.set([0, 0.5, 1, 0.5], i * 4);
      if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
    }
    geometry.setAttribute("position", this.position);
    geometry.setAttribute("color", this.color);
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(index);
    this.line = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: this.edge, vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    const ring = (inner: number, outer: number, color: string, opacity: number) => new THREE.Mesh(
      new THREE.RingGeometry(inner, outer, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.landing = ring(0.28, 0.4, "#fff3c4", 0.95);
    this.blast = ring(GRENADE.radius - 0.12, GRENADE.radius, "#ff6a4a", 0.3);
    this.burst = ring(0, 0.3, "#ff6a4a", 0.85);
    for (const mesh of [this.line, this.landing, this.blast, this.burst]) { mesh.frustumCulled = false; mesh.renderOrder = 10; }
    this.group.add(this.line, this.landing, this.blast, this.burst);
    this.group.visible = false;
  }

  /** Shows the first `steps` steps of a flight, as `camera` sees it. `height` is the picture's, in pixels. */
  show(path: GrenadeFlight, steps: number, camera: THREE.PerspectiveCamera, height: number) {
    const last = Math.min(path.points.length - 1, Math.max(1, steps), MOST - 1), lands = path.impact >= 0 && path.impact <= last;
    const airburst = last < path.points.length - 1 ? !lands : path.airborne;
    camera.getWorldDirection(_ahead);
    _eye.setFromMatrixPosition(camera.matrixWorld);
    // Meters across, a meter away, for one pixel.
    const pixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.max(1, height);
    let gone = 0;
    for (let i = 0; i <= last; i++) {
      _at.fromArray(path.points[i]);
      if (i < last) _way.subVectors(_next.fromArray(path.points[i + 1]), _at);
      const landed = lands && i >= path.impact;
      const half = (landed ? ROLL_WIDTH : WIDTH) * pixel * Math.max(0.3, _side.subVectors(_at, _eye).dot(_ahead)) / 2;
      // Lying still it has no way to go: the line keeps the one it had.
      _side.cross(_way).normalize().multiplyScalar(half);
      this.position.setXYZ(i * 2, _at.x - _side.x, _at.y - _side.y, _at.z - _side.z);
      this.position.setXYZ(i * 2 + 1, _at.x + _side.x, _at.y + _side.y, _at.z + _side.z);
      const { r, g, b } = landed ? ROLL_COLOR : FLIGHT_COLOR, alpha = THREE.MathUtils.smoothstep(gone, FADE_FROM, FADE_TO) * (landed ? 0.75 : 1);
      this.color.setXYZW(i * 2, r, g, b, alpha);
      this.color.setXYZW(i * 2 + 1, r, g, b, alpha);
      if (i < last) gone += _way.length();
    }
    this.line.geometry.setDrawRange(0, last * 6);
    this.position.needsUpdate = this.color.needsUpdate = true;
    // The ring lies on whatever the grenade strikes first.
    this.landing.visible = lands && !!path.impactNormal;
    if (this.landing.visible) {
      _normal.fromArray(path.impactNormal!);
      this.landing.position.fromArray(path.points[path.impact]).addScaledVector(_normal, 0.04);
      this.landing.quaternion.setFromUnitVectors(FACE, _normal);
    }
    // The blast radius stays level, since that's how it reads, wherever it goes off.
    for (const ring of [this.blast, this.burst]) {
      ring.position.fromArray(path.points[last]);
      if (!airburst) ring.position.y += 0.05;
      ring.quaternion.setFromUnitVectors(FACE, UP);
    }
    (this.blast.material as THREE.MeshBasicMaterial).opacity = airburst ? 0.55 : 0.3;
    this.group.visible = true;
    return airburst;
  }

  hide() { this.group.visible = false; }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
    this.edge.dispose();
  }
}
