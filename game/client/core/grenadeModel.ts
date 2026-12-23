import * as THREE from "three";

/** The frag's body: its half-height is what the world model scales up to the physics ball's radius. */
export const BODY_HALF_HEIGHT = 0.0401, BODY_RADIUS = 0.0349;

/** Half the body's outline from the bottom up: [radius, height]. It bulges to a seam round the middle. */
const BODY: [number, number][] = [
  [0, -0.0401], [0.0125, -0.0396], [0.0215, -0.0362], [0.0285, -0.0287], [0.0327, -0.0178], [0.0341, -0.006], [0.0342, -0.0018],
  [0.0349, -0.0012], [0.0349, 0.0012], [0.0342, 0.0018], [0.0341, 0.006], [0.0326, 0.0168], [0.0309, 0.0212], [0.0307, 0.0215],
  [0.0287, 0.0249], [0.0285, 0.0252], [0.0225, 0.0325], [0.0165, 0.0368], [0.0132, 0.0384], [0.0128, 0.0402],
];
const OLIVE = new THREE.Color("#4d583b"), SEAM = new THREE.Color("#3a432d"), BAND = new THREE.Color("#c9a02c");
const FUSE: [number, number][] = [
  [0.0128, 0.0396], [0.0128, 0.0446], [0.0118, 0.0456], [0.0096, 0.0459], [0.0093, 0.0466], [0.0093, 0.0553], [0.0083, 0.0566], [0, 0.0567],
];
/**
 * The safety lever's middle line, [out, up], from over the fuse down the side of the body: the
 * hand holding the grenade keeps it pressed, and it flies off with the throw.
 */
const LEVER: [number, number][] = [
  [-0.0085, 0.0566], [-0.0075, 0.0582], [0.0085, 0.0582], [0.0145, 0.0556], [0.0205, 0.0484], [0.0272, 0.0382], [0.0333, 0.0262],
  [0.0368, 0.0135], [0.0379, 0], [0.0371, -0.0125], [0.0372, -0.0185],
];
const LEVER_THICK = 0.0013;
/** Height of the pin through the fuse, and the pull ring on its left end. */
const PIN_UP = 0.0512;
const RING = { at: -0.0243, radius: 0.0112, wire: 0.00125 };
/** Where the ring is pinched: its far edge, in the grenade's frame. */
export const RING_EDGE = [RING.at - RING.radius, PIN_UP, 0] as const;

const lathe = (outline: [number, number][], segments: number) => new THREE.LatheGeometry(outline.map(([r, y]) => new THREE.Vector2(r, y)), segments);

/** A flat strip bent along `line` in the XY plane, `width` wide across it. */
function strip(line: [number, number][], width: (k: number) => number, thick: number) {
  const positions: number[] = [];
  const rows = line.map(([x, y], i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / length * thick / 2, ny = (b[0] - a[0]) / length * thick / 2;
    const w = width(i / (line.length - 1)) / 2;
    return [[x + nx, y + ny, -w], [x + nx, y + ny, w], [x - nx, y - ny, w], [x - nx, y - ny, -w]];
  });
  const quad = (a: number[], b: number[], c: number[], d: number[]) => positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let i = 0; i + 1 < rows.length; i++) for (let k = 0; k < 4; k++) quad(rows[i][k], rows[i][(k + 1) % 4], rows[i + 1][(k + 1) % 4], rows[i + 1][k]);
  quad(rows[0][3], rows[0][2], rows[0][1], rows[0][0]);
  const last = rows[rows.length - 1];
  quad(last[0], last[1], last[2], last[3]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * A frag grenade standing on its base: olive body with a seam and a yellow band, steel fuse, lever
 * down its right side (+X) and pull ring on its left. In the world only `body` and `fuse` are left.
 */
export function createGrenadeParts() {
  const steel = new THREE.MeshStandardMaterial({ color: "#8a8d86", roughness: 0.42, metalness: 0.65 });
  const painted = lathe(BODY, 22);
  const at = painted.getAttribute("position"), colors = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) {
    const y = at.getY(i);
    (Math.abs(y) < 0.0015 ? SEAM : y > 0.0213 && y < 0.0251 ? BAND : OLIVE).toArray(colors, i * 3);
  }
  painted.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const body = new THREE.Mesh(painted, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 }));
  const fuse = new THREE.Mesh(lathe(FUSE, 14), steel);
  return { body, fuse, steel };
}

/** The whole grenade, for the hand: `pin` (with its ring) comes off when pulled, `lever` with the throw. */
export function createHandGrenade() {
  const group = new THREE.Group(), pin = new THREE.Group();
  const { body, fuse, steel } = createGrenadeParts();
  const lever = new THREE.Mesh(strip(LEVER, (k) => 0.0165 - 0.0045 * k, LEVER_THICK), new THREE.MeshStandardMaterial({ color: "#6d7359", roughness: 0.5, metalness: 0.45 }));
  const ring = new THREE.Mesh(new THREE.TorusGeometry(RING.radius, RING.wire, 6, 20), steel);
  ring.position.set(RING.at, PIN_UP, 0);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.0011, 0.0011, 0.026, 6), steel);
  rod.rotation.z = Math.PI / 2;
  rod.position.set(0, PIN_UP, 0);
  pin.add(ring, rod);
  group.add(body, fuse, lever, pin);
  group.traverse((o) => { if (o instanceof THREE.Mesh) { o.renderOrder = 9; o.frustumCulled = false; } });
  group.visible = false;
  return { group, pin, lever };
}
