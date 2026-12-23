import * as THREE from "three";
import { BODY_HALF_HEIGHT, BODY_RADIUS, createGrenadeParts } from "./grenadeModel";
import { GRENADE_RADIUS, GRENADE_STEP_HZ } from "../../shared/grenade";
import { GRAVITY, TICK_MS } from "../../shared/constants";

type V3 = [number, number, number];

/** In the world the model matches the physics ball, so it rests on the ground and reads at range. */
const WORLD_SCALE = GRENADE_RADIUS / BODY_HALF_HEIGHT;
/** How long a throw takes to grow from hand size to world size. */
const GROW_MS = 250;
/** A predicted throw the server never confirms is dropped after this. */
const UNCONFIRMED_MS = 900;
/** Your own grenade only warns you once it has had time to leave and come back. */
const OWN_WARNING_MS = 1200;
/** Your throw flies on as predicted while the server's is within this (m) of where it has just been. */
const STRAYED = 0.6;
const LOOK_BACK_STEPS = 25;
/** End over end out of the hand (rad/s), and how fast it takes up the ground's roll and lies down (1/s). */
const TUMBLE = 11;
const TAKE_ROLL = 22;
const LIE_DOWN = 7;
/** The lever springs off as the grenade leaves the hand, and is gone after this long. */
const LEVER_MS = 900;

const _was = new THREE.Vector3();
const _go = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _long = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

interface Shown {
  group: THREE.Group;
  model: THREE.Group;
  bornAt: number;
  owner: string;
  at: THREE.Vector3;
  /** The server's last two positions of it and when the newer came in; null until it confirms a predicted throw. */
  target: THREE.Vector3 | null;
  from: THREE.Vector3;
  targetAt: number;
  every: number;
  /** The predicted flight of your own throw, one point per physics step. */
  path: V3[] | null;
  /** What is left (m) of a jump from the predicted flight to the server's. */
  off: THREE.Vector3;
  /** How it turns (rad/s, world space), and how long it has been moving along the ground (s). */
  spin: THREE.Vector3;
  level: number;
}

/** Live grenades in the world: your own from the moment it leaves the hand, everyone's from the server. */
export class ThrownGrenades {
  private template = new THREE.Group();
  private shown = new Map<string, Shown>();
  /** Your throws the server hasn't confirmed yet, oldest first. */
  private predicted: Shown[] = [];
  private lever: { mesh: THREE.Mesh; vel: THREE.Vector3; spin: THREE.Vector3; until: number } | null = null;

  constructor(private scene: THREE.Scene) {
    const { body, fuse } = createGrenadeParts();
    this.template.add(body, fuse);
  }

  private add(position: V3, now: number, owner: string, path: V3[] | null, turn?: THREE.Quaternion): Shown {
    const group = new THREE.Group(), model = this.template.clone();
    group.add(model);
    if (turn) model.quaternion.copy(turn);
    model.scale.setScalar(path ? 1 : WORLD_SCALE);
    const at = new THREE.Vector3(...position);
    group.position.copy(at);
    this.scene.add(group);
    return { group, model, bornAt: now, owner, at, target: null, from: at.clone(), targetAt: now, every: TICK_MS, path, off: new THREE.Vector3(), spin: new THREE.Vector3(), level: 0 };
  }

  /** Shows your own throw at once, along `points`, out of `hand`: the grenade held there, whose lever flies off. */
  predict(points: V3[], now: number, owner: string, hand?: { group: THREE.Object3D; lever: THREE.Mesh }) {
    this.predicted.push(this.add(points[0], now, owner, points, hand?.group.quaternion));
    if (!hand || points.length < 2) return;
    const vel = _go.set(points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]).multiplyScalar(GRENADE_STEP_HZ);
    const side = _axis.crossVectors(vel, UP).normalize();
    this.lever?.mesh.removeFromParent();
    const mesh = this.lever?.mesh ?? new THREE.Mesh(hand.lever.geometry, hand.lever.material);
    hand.group.updateWorldMatrix(true, false);
    mesh.position.copy(hand.group.position);
    mesh.quaternion.copy(hand.group.quaternion);
    this.scene.add(mesh);
    this.lever = { mesh, vel: vel.clone().multiplyScalar(0.3).addScaledVector(side, 1.3).addScaledVector(UP, 1.6), spin: new THREE.Vector3(9, 21, -16), until: now + LEVER_MS };
  }

  update(dt: number, now: number, live: { forEach(fn: (g: { owner: string; x: number; y: number; z: number }, id: string) => void): void; has(id: string): boolean } | undefined, self: string) {
    live?.forEach((g, id) => {
      let s = this.shown.get(id);
      if (!s) {
        s = (g.owner === self ? this.predicted.shift() : undefined) ?? this.add([g.x, g.y, g.z], now, g.owner, null);
        this.shown.set(id, s);
      }
      if (!s.target) {
        s.target = new THREE.Vector3(g.x, g.y, g.z);
        s.targetAt = now;
        s.from.copy(s.target);
      } else if (s.target.x !== g.x || s.target.y !== g.y || s.target.z !== g.z) {
        this.alongTicks(s, now, s.from);
        s.every += (THREE.MathUtils.clamp(now - s.targetAt, 25, 90) - s.every) * 0.2;
        s.target.set(g.x, g.y, g.z);
        s.targetAt = now;
      }
    });
    for (const [id, s] of this.shown) {
      if (live?.has(id)) this.move(s, dt, now);
      else { s.group.removeFromParent(); this.shown.delete(id); }
    }
    this.predicted = this.predicted.filter((s) => {
      if (now - s.bornAt < UNCONFIRMED_MS) { this.move(s, dt, now); return true; }
      s.group.removeFromParent();
      return false;
    });
    const lever = this.lever;
    if (lever) {
      lever.mesh.visible = now < lever.until;
      if (!lever.mesh.visible) return;
      lever.vel.y -= GRAVITY * dt;
      lever.mesh.position.addScaledVector(lever.vel, dt);
      turnBy(lever.mesh.quaternion, lever.spin, dt);
    }
  }

  /** Where the server's grenade is drawn: from one tick's place to the next at an even speed. */
  private alongTicks(s: Shown, now: number, out: THREE.Vector3) {
    return out.lerpVectors(s.from, s.target!, Math.min(1, (now - s.targetAt) / s.every));
  }

  private move(s: Shown, dt: number, now: number) {
    const { path, at } = s;
    _was.copy(at);
    if (path) {
      // The server runs the same flight, a moment behind: yours goes on where it will be.
      // (Thrown in the middle of a frame, it is a moment younger than nothing in that one.)
      const step = Math.max(0, now - s.bornAt) / 1000 * GRENADE_STEP_HZ, i = Math.min(path.length - 1, Math.floor(step)), j = Math.min(path.length - 1, i + 1);
      at.fromArray(path[i]).lerp(_go.fromArray(path[j]), Math.min(1, step - i));
      if (s.target) {
        let nearest = Infinity;
        for (let k = Math.max(0, i - LOOK_BACK_STEPS); k <= j; k++) nearest = Math.min(nearest, _go.fromArray(path[k]).distanceTo(s.target));
        if (nearest > STRAYED) {
          s.path = null;
          s.off.subVectors(at, this.alongTicks(s, now, _go));
        }
      }
    } else {
      this.alongTicks(s, now, at).add(s.off.multiplyScalar(Math.exp(-dt * 9)));
    }
    if (path || s.model.scale.x < WORLD_SCALE) s.model.scale.setScalar(THREE.MathUtils.lerp(1, WORLD_SCALE, THREE.MathUtils.clamp((now - s.bornAt) / GROW_MS, 0, 1)));
    this.tumble(s, _go.subVectors(at, _was).divideScalar(Math.max(dt, 1e-3)), dt);
    // Lying on its side it is not as deep as standing up: it still touches the ground.
    _long.copy(UP).applyQuaternion(s.model.quaternion);
    const deep = Math.hypot(BODY_RADIUS * Math.sqrt(1 - Math.min(1, _long.y ** 2)), BODY_HALF_HEIGHT * _long.y) * s.model.scale.x;
    s.group.position.copy(at);
    s.group.position.y -= Math.min(1, s.level * 8) * (GRENADE_RADIUS - deep);
  }

  /** It turns end over end through the air, rolls as its way along the ground has it, and comes to lie on its side. */
  private tumble(s: Shown, vel: THREE.Vector3, dt: number) {
    const flat = Math.hypot(vel.x, vel.z);
    if (s.spin.lengthSq() === 0 && flat > 1) s.spin.crossVectors(UP, vel).normalize().multiplyScalar(TUMBLE).addScaledVector(UP, 2.5);
    s.level = Math.abs(vel.y) < 0.4 + flat * 0.25 && Math.abs(vel.y) < 2 ? s.level + dt : 0;
    if (s.level > 0.07) {
      const take = 1 - Math.exp(-dt * TAKE_ROLL);
      s.spin.lerp(_axis.crossVectors(UP, vel).divideScalar(GRENADE_RADIUS), take);
      if (flat < 1.5) {
        _long.copy(UP).applyQuaternion(s.model.quaternion);
        const lean = Math.asin(THREE.MathUtils.clamp(_long.y, -1, 1));
        _axis.crossVectors(_long, UP);
        if (_axis.lengthSq() < 1e-4) _axis.set(1, 0, 0);
        turnBy(s.model.quaternion, _axis.normalize().multiplyScalar(-lean * LIE_DOWN * (1 - flat / 1.5)), dt);
      }
    }
    turnBy(s.model.quaternion, s.spin, dt);
  }

  /** The closest live grenade within `radius` of `from` that `threatens` you and can reach you. */
  nearest(from: V3, radius: number, now: number, self: string, threatens: (owner: string) => boolean, reaches: (at: V3) => boolean): V3 | null {
    let best: V3 | null = null, bestDistance = radius;
    for (const s of this.shown.values()) {
      if (!s.target || !threatens(s.owner) || (s.owner === self && now - s.bornAt < OWN_WARNING_MS)) continue;
      const at = s.target.toArray() as V3;
      const d = Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]);
      if (d < bestDistance && reaches(at)) { best = at; bestDistance = d; }
    }
    return best;
  }

  dispose() {
    for (const s of [...this.shown.values(), ...this.predicted]) s.group.removeFromParent();
    this.lever?.mesh.removeFromParent();
    this.shown.clear();
    this.predicted = [];
    this.template.traverse((o) => {
      if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    });
  }
}

/** Turns `quaternion` at `spin` (rad/s, world space) for `dt` seconds. */
function turnBy(quaternion: THREE.Quaternion, spin: THREE.Vector3, dt: number) {
  const rate = spin.length();
  if (rate > 1e-4) quaternion.premultiply(_turn.setFromAxisAngle(_axis.copy(spin).divideScalar(rate), rate * dt));
}
