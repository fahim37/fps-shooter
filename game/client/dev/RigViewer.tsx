"use client";

import { Suspense, use, useCallback, useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, Environment } from "@react-three/drei";
import * as THREE from "three";
import { loadCharacter } from "../assets/characters";
import { EJECTION, loadWeapons } from "../assets/weapons";
import { Casings } from "../core/casings";
import { CharacterRig, type RigState } from "../player/CharacterRig";
import { VIEW_ELBOWS, VIEW_HOLD } from "../player/viewHold";
import { HitShapes, SHAPES } from "../player/hitShapes";
import { MeshHit } from "../player/meshHit";
import { quickScope } from "../player/quickScope";
import { hitboxes, rayVsPose } from "../../shared/hitboxes";
import { claimFits } from "../../shared/hitclaim";
import type { WeaponId } from "../../shared/weapons";
import type { HeldId } from "../player/grip";
import { drawInFront } from "../player/inFront";
import { GrenadeArm, THROW_RELEASE } from "../player/grenadeHold";
import { createHandGrenade } from "../core/grenadeModel";
import { DEFAULT_OPTICS, opticFov } from "../../shared/optics";
import { rigQuery, type RigQuery } from "./rigQuery";
import { gunSideView, gripNames, gunTopView, handLayout, solveGrips } from "./gripSolver";

const WEAPONS: WeaponId[] = ["ar", "smg", "shotgun", "sniper", "pistol", "knife", "katana"];

function Rigs({ pitch, speed, reload, ads, shot, draw, solo, move, weapon, swing, inspect, trick, heavy, sprint }: RigQuery) {
  const template = use(loadCharacter());
  const weapons = use(loadWeapons());
  // Two per gun, one of each team, side by side.
  const rigs = useMemo(() => (solo ? [weapon] : WEAPONS).flatMap((w) => (solo ? [1] : [1, 2]).map((team) => {
    const r = new CharacterRig(template, weapons, team, "tpp");
    r.setWeapon(w);
    return r;
  })), [template, weapons, solo, weapon]);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    (window as unknown as { __rigs: CharacterRig[]; THREE: typeof THREE }).__rigs = rigs;
    (window as unknown as { THREE: typeof THREE }).THREE = THREE;
    // For scripts/dev/hit-accuracy.ts: the hit shapes and shared ray tests, as the game uses them.
    (window as unknown as { __hit: unknown }).__hit = { HitShapes, SHAPES, MeshHit, rayVsPose, hitboxes, claimFits };
    rigs.forEach((r) => scene.add(r.object));
    return () => rigs.forEach((r) => r.dispose());
  }, [rigs, scene]);
  useFrame((_, dt) => {
    rigs.forEach((r, i) => {
      const s: RigState = {
        x: solo ? 0 : (Math.floor(i / 2) - 2) * 1.3, y: 0, z: solo ? 0 : (i % 2) * 1.7, yaw: Math.PI * 0.75, pitch, speed, moveYaw: Math.PI * 0.75 + move,
        crouch: false, grounded: true, alive: true, sprint, ads, reload, sinceShot: shot, sinceDraw: draw, swing, sinceInspect: inspect, trick, heavy, bladeTrail: true,
      };
      r.update(Math.min(dt, 0.05), s);
    });
  });
  return null;
}

/** Close-up cameras: metres from the knuckles, in the viewer's world (the gun points along -Z). */
const LOOKS: Record<string, [number, number, number]> = {
  left: [-0.36, 0.05, 0.02], right: [0.36, 0.05, 0.02], above: [0.03, 0.38, 0.08], below: [-0.05, -0.36, 0.06],
  front: [-0.08, 0.02, -0.36], back: [0.03, 0.08, 0.36], high: [-0.26, 0.24, 0.12],
};
const FPP_EYE = new THREE.Vector3(0, 1.62, 0);

/** For scripts/dev/grip-bake.ts: solves a gun's hand poses here, where the real meshes are loaded. */
if (typeof window !== "undefined") {
  (window as unknown as { __grips: unknown }).__grips = {
    names: gripNames,
    bake: async (weapon: HeldId, only?: string) => solveGrips(await loadCharacter(), await loadWeapons(), weapon, only),
    hand: async () => handLayout(await loadCharacter()),
    sideView: async (weapon: WeaponId, y: [number, number], z: [number, number], step?: number, x?: number, halfWidth?: number) =>
      gunSideView(await loadWeapons(), weapon, y, z, step, x, halfWidth),
    topView: async (weapon: WeaponId, y: number, x: [number, number], z: [number, number], step?: number) =>
      gunTopView(await loadWeapons(), weapon, y, x, z, step),
  };
}

const _at = new THREE.Vector3(), _turn = new THREE.Quaternion(), _still = new THREE.Vector3(), _still2 = new THREE.Vector3();
const show = (object: THREE.Object3D, on: boolean) => { object.visible = on; };
const _noSway = { x: 0, y: 0 };
const _view = new THREE.Quaternion(), _viewEuler = new THREE.Euler();

/** The camera's angle at this much aim, as the game zooms it (LocalPlayer.currentFov). */
const viewFov = (q: RigQuery) => q.orbit ? 40 : q.fov + (opticFov(q.weapon, q.optic ?? DEFAULT_OPTICS[q.weapon], q.fov) - q.fov) * q.ads;

function FppRig(props: RigQuery) {
  const { weapon } = props;
  const template = use(loadCharacter());
  const weapons = use(loadWeapons());
  const rig = useMemo(() => {
    const r = new CharacterRig(template, weapons, 1, "fpp", true);
    r.setWeapon(weapon);
    // &backfaces=1 paints the inside of the arms magenta, so an open sleeve end shows up in a
    // screenshot (scripts/dev/sleeve-check.ts counts it).
    if (typeof location !== "undefined" && new URLSearchParams(location.search).has("backfaces")) {
      const inside = new THREE.MeshBasicMaterial({ color: 0xff00ff, side: THREE.BackSide });
      const arms: THREE.SkinnedMesh[] = [];
      r.object.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && m.visible) arms.push(m); });
      for (const m of arms) {
        // Only the sleeves: triangles whose vertices follow no hand or finger bone (the glove's own
        // cuff opening is natural and reads as shadow).
        const glove = new Set(m.skeleton.bones.map((bone, i) => (/^(hand|index|middle|ring|pinky|thumb)_/.test(bone.name) ? i : -1)).filter((i) => i >= 0));
        const skinIndex = m.geometry.getAttribute("skinIndex"), skinWeight = m.geometry.getAttribute("skinWeight");
        const onGlove = (v: number) => { for (let k = 0; k < 4; k++) if (skinWeight.getComponent(v, k) > 0.05 && glove.has(skinIndex.getComponent(v, k))) return true; return false; };
        const index = m.geometry.getIndex()!, kept: number[] = [];
        for (let i = 0; i < index.count; i += 3) {
          const tri = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
          if (!tri.some(onGlove)) kept.push(...tri);
        }
        const sleeves = m.geometry.clone();
        sleeves.setIndex(kept);
        const shell = new THREE.SkinnedMesh(sleeves, inside);
        shell.bind(m.skeleton, m.bindMatrix);
        shell.frustumCulled = false;
        m.parent!.add(shell);
      }
    }
    return r;
  }, [template, weapons, weapon]);
  const scene = useThree((s) => s.scene);
  // The camera and renderer are looked up when a pose is drawn: this viewer moves the camera itself.
  const get = useThree((s) => s.get);
  const casings = useMemo(() => new Casings(), []);
  const grenade = useMemo(() => {
    const held = createHandGrenade();
    drawInFront(held.group);
    return { ...held, arm: new GrenadeArm() };
  }, []);
  // `__rig.show(query)` takes over from the URL, without a page load per pose.
  const live = useRef<RigQuery>(null);
  const pose = useCallback((dt: number, clock: number, q: RigQuery) => {
    const { camera } = get();
    // Filming: how far in, with everything that starts at a time started then.
    const film = q.film ? clock : -1, since = (at: number) => (film < 0 || at < 0 ? at : film - at);
    const yaw = film < 0 ? 0 : q.turn * Math.min(film, 0.25);
    const view = _view.setFromEuler(_viewEuler.set(q.pitch, yaw, 0, "YXZ"));
    // Orbit mode inspects the viewmodel from outside; the rig still sees the player's eye.
    if (!q.orbit) {
      camera.position.copy(FPP_EYE);
      camera.quaternion.copy(view);
    } else if (live.current) {
      camera.position.set(...q.cam);
      camera.lookAt(...(q.target ?? [0.06, 1.42, -0.42] as const));
    }
    const lens = camera as THREE.PerspectiveCamera;
    lens.fov = viewFov(q);
    lens.updateProjectionMatrix();
    camera.updateMatrixWorld();
    rig.setWeapon(q.weapon);
    const holds = VIEW_HOLD as Record<string, number[]>, elbows = VIEW_ELBOWS as Record<string, { r: number[]; l: number[] }>;
    const arms = elbows[q.weapon] ?? elbows.gun;
    const kept = { hold: holds[q.weapon], r: arms.r, l: arms.l };
    if (q.hold) holds[q.weapon] = q.hold;
    if (q.er) arms.r = q.er;
    if (q.el) arms.l = q.el;
    const nade = q.nade >= 0 || q.thrown >= 0 ? grenade.arm.update(dt, { hold: 1, throwing: q.thrown >= 0 ? 1 - q.thrown : 0, sincePull: q.nade < 0 ? 9 : q.nade, lob: q.lob, sway: _noSway, rise: 0 }) : undefined;
    rig.update(dt, {
      grenade: nade, throwing: nade?.weight ?? 0,
      x: 0, y: 0, z: 0, yaw, pitch: q.pitch, eye: FPP_EYE, view, optic: q.optic, fov: q.orbit ? undefined : lens.fov,
      speed: q.speed, moveYaw: yaw + q.move, stride: (film < 0 ? q.time : (film * q.speed) / (q.sprint > 0.5 ? 2.6 : 2.1)) * Math.PI, crouch: q.crouch, grounded: !q.air, alive: true, sprint: q.sprint, reload: q.reload, sinceDraw: film < 0 ? q.draw : since(q.draw),
      swing: q.swing, sinceInspect: q.inspect, trick: q.trick, heavy: q.heavy, bladeTrail: true,
      // &fire=rpm keeps shooting at that rate, to watch the gun kick.
      sinceShot: film >= 0 ? (film < q.shot || q.shot < 0 ? -1 : q.fire > 0 ? (film - q.shot) % (60 / q.fire) : film - q.shot) : q.fire > 0 ? clock % (60 / q.fire) : q.shot,
      // &raise=up|down: `ads` is the linear raise progress, drawn with the quick-scope move.
      ads: q.raise ? THREE.MathUtils.smoothstep(q.ads, 0, 1) : q.ads,
      quickScope: q.raise ? quickScope(q.weapon, q.ads, q.raise === "up", q.optic) : undefined,
    });
    show(grenade.group, !!nade && q.thrown < THROW_RELEASE);
    if (nade) grenade.arm.place(grenade.group, grenade.pin, rig.inst.bones.get("hand_r")!, rig.inst.bones.get("hand_l"));
    if (q.look) {
      const [side, from] = q.look.split("-");
      const at = (name: string, out: THREE.Vector3) => out.setFromMatrixPosition(rig.inst.bones.get(name)!.matrixWorld);
      const knuckles = at(`hand_${side}`, _at).lerp(at(`middle_02_${side}`, _still2), 0.6);
      camera.position.copy(knuckles).add(_still2.set(...(LOOKS[from] ?? LOOKS.left)));
      camera.lookAt(knuckles);
      camera.updateMatrixWorld();
    }
    holds[q.weapon] = kept.hold;
    arms.r = kept.r;
    arms.l = kept.l;
  }, [get, rig, grenade]);
  // `solo=1` in a live pose shows the third-person body instead, played for `time` seconds.
  const body = useMemo(() => new CharacterRig(template, weapons, 1, "tpp"), [template, weapons]);
  const poseBody = useCallback((q: RigQuery) => {
    const { camera } = get();
    const lens = camera as THREE.PerspectiveCamera;
    lens.fov = 40;
    lens.updateProjectionMatrix();
    body.setWeapon(q.weapon);
    // The clips start over, so a pose at `time` is always the same one.
    body.rewind();
    const frames = Math.max(1, Math.round(q.time * 60)), dt = 1 / 60;
    const now: Record<string, number> = { speed: q.speed, move: q.move, turn: 0, crouch: Number(q.crouch), sprint: q.sprint, ads: q.ads, pitch: q.pitch, jump: 0, slide: q.slide };
    let x = 0, y = 0, z = 0, vy = 0, turn = 0, vx = NaN, vz = 0, jumped = -1;
    const yaw = () => Math.PI * 0.75 + turn;
    for (let i = 0; i < frames; i++) {
      const left = (frames - 1 - i) * dt;
      const since = (at: number) => (at < 0 ? -1 : at - left);
      for (const step of q.play) if (i * dt >= step.at) now[step.key] = step.to;
      turn += Math.max(-9 * dt, Math.min(9 * dt, now.turn - turn));
      const way = yaw() + now.move, tx = -Math.sin(way) * now.speed, tz = -Math.cos(way) * now.speed;
      if (Number.isNaN(vx)) { vx = tx; vz = tz; }
      const ease = Math.min(1, dt * 11);
      vx += (tx - vx) * ease;
      vz += (tz - vz) * ease;
      const leap = q.play.findLastIndex((step) => step.key === "jump" && i * dt >= step.at);
      if (leap > jumped) { jumped = leap; vy = 6.4; y = 1e-3; }
      if (y > 0) { vy -= 20 * dt; y = Math.max(0, y + vy * dt); }
      x += vx * dt; z += vz * dt;
      body.update(dt, {
        x, y, z, yaw: yaw(), pitch: now.pitch, speed: Math.hypot(vx, vz), moveYaw: Math.atan2(-vx, -vz), crouch: now.crouch > 0.5, slide: now.slide, lean: q.lean,
        grounded: !q.air && y <= 0, alive: true, sprint: now.sprint, ads: now.ads, reload: q.reload, optic: q.optic,
        sinceShot: since(q.shot), sinceDraw: since(q.draw), swing: q.swing, sinceInspect: since(q.inspect), trick: q.trick, heavy: q.heavy, bladeTrail: true,
      });
    }
    const [tx, ty, tz] = q.target ?? [0, 1.1, 0];
    camera.position.set(q.cam[0] + x, q.cam[1], q.cam[2] + z);
    camera.lookAt(tx + x, ty, tz + z);
    camera.updateMatrixWorld();
  }, [get, body]);
  useEffect(() => {
    const w = window as unknown as { __rigs: CharacterRig[]; THREE: typeof THREE; __rig: unknown };
    w.__rigs = [rig];
    w.THREE = THREE;
    w.__rig = {
      /** Shows a pose, given as the page's own query, once every eased motion has settled. Returns the picture. */
      show: (query: string) => {
        const params = new URLSearchParams(query);
        const q = live.current = rigQuery((key) => params.get(key) ?? undefined);
        rig.setVisible(!q.solo);
        body.setVisible(q.solo);
        if (q.solo) poseBody(q);
        else if (q.film) {
          rig.setVisible(false);
          rig.setVisible(true);
          for (let i = 0; i < 20; i++) pose(1 / 60, 0, { ...q, shot: 9, draw: -1 });
          for (let i = 0; i <= Math.round(q.time * 60); i++) pose(1 / 60, i / 60, q);
        } else for (let i = 0; i < 30; i++) pose(1 / 30, 0, q);
        const { gl, camera } = get();
        gl.render(scene, camera);
        return gl.domElement;
      },
    };
    body.setVisible(false);
    scene.add(rig.object, body.object, casings.mesh, grenade.group);
    return () => { rig.dispose(); body.dispose(); scene.remove(casings.mesh, grenade.group); };
  }, [rig, body, scene, casings, grenade, get, pose, poseBody]);
  useFrame((state, dt) => {
    const q = live.current ?? props;
    if (q.solo) return;
    pose(Math.min(dt, 0.05), state.clock.elapsedTime, q);
    // Spent cases, as the game throws them.
    const ejection = EJECTION[q.weapon];
    if (rig.ejected && ejection) casings.eject(rig.gunToWorld(ejection.port, _at, _turn), _turn, _still, ejection, 0);
    casings.update(Math.min(dt, 0.05));
  });
  return null;
}

export default function RigViewer(props: RigQuery) {
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <Canvas shadows camera={{ position: props.cam, fov: props.fpp && !props.orbit ? props.fov : 40, near: 0.02 }} gl={{ preserveDrawingBuffer: true }}>
        <color attach="background" args={["#9aa6ad"]} />
        <directionalLight position={[3, 6, 4]} intensity={2.5} castShadow />
        <Suspense fallback={null}>
          <Environment preset="city" />
          {props.fpp ? <FppRig {...props} /> : <Rigs {...props} />}
        </Suspense>
        {props.fpp && <gridHelper args={[60, 60, "#666", "#666"]} position={[0, 0.002, 0]} />}
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[60, 60]} />
          <meshStandardMaterial color="#777" />
        </mesh>
        {props.fpp && !props.orbit ? null : <OrbitControls target={props.target ?? (props.fpp ? [0.06, 1.42, -0.42] : [0, 1.1, 0])} />}
      </Canvas>
    </div>
  );
}
