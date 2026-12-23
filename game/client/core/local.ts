import * as THREE from "three";
import { Mover, newMoveState, type MoveState } from "../../shared/movement";
import { raycastWorld, type Rapier, type World } from "../../shared/physics";
import { aimDir, spreadDir, zoomSensitivity } from "../../shared/aim";
import { WEAPONS, GRENADE, SCOPE_UP, currentSpread, fireIntervalMs, reloadClipAt, reloadMs, reloadNeed, reloadSkip, reloadedRounds, type MeleeId, type WeaponId } from "../../shared/weapons";
import { bladeCues, cutContact, cutSeconds, drawSeconds, inspectSeconds, nextSwing, swingSeconds } from "../player/handling";
import { quickScope } from "../player/quickScope";
import { grenadeVelocity } from "../../shared/grenade";
import { EYE_HEIGHT, CROUCH_EYE_HEIGHT, SLIDE_EYE_HEIGHT, GRENADES_PER_LIFE, JUMP_BUFFER_MS, SPRINT_SPEED } from "../../shared/constants";
import { F_ADS, F_CROUCH, F_GROUNDED, F_RELOADING, F_RELOAD_SKIP_SHIFT, F_SLIDE, F_DASH, F_SPRINT, type AmmoEvent, type GrenadeMsg, type LoadoutEvent, type MeleeMsg, type PoseMsg, type SpawnEvent } from "../../shared/messages";
import type { Input } from "./input";
import type { Game } from "./game";
import { TUNING_DEFAULTS, useSettings } from "../settings";
import { audio } from "./audio";
import { ShotCadence } from "./cadence";
import { RenderMotion } from "./motion";
import { useLoadout } from "../loadout";
import { THROW_RELEASE } from "../player/grenadeHold";
import { OPTICS, RED_DOT_UP, opticFov } from "../../shared/optics";
import { LEAN_RATE, LEAN_ROLL, clampLean, leanOffset } from "../../shared/lean";
import { EMOTES, type EmoteId } from "../../shared/showcase";

type V3 = [number, number, number];

const SEND_INTERVAL = 1000 / 30;
/** After an emote the gun is drawn again before it can fire. */
const EMOTE_DRAW_MS = 300;
const STEP = 1 / 120;

/** Paved surfaces (roads, plaza) for footstep sounds. */
function onStone(x: number, z: number, y: number) {
  return y > 0.05 || Math.abs(x) < 12 && Math.abs(z) < 12 || Math.abs(z) < 3 || Math.abs(x) < 3;
}

/** A throw's swing and follow-through take 1 / this seconds. */
const THROW_ANIM_RATE = 2.4;
/** A sprint widens the view this much (degrees): in third person, in first person; a slide adds more. */
const TPP_SPRINT_FOV = 5;
const FPP_SPRINT_FOV = 2.5;
const SLIDE_FOV = 5;
/** How much a dash widens the view (degrees). */
const DASH_FOV = 17;
/** View roll (rad) through a slide, and at a full-speed strafe. */
const SLIDE_ROLL = 0.05;
/**
 * First-person view twist per shot (rad), either way at random, gone again in a fraction of a
 * second. Looks only: a roll about the line of sight leaves the aim point where it was.
 */
const SHOT_ROLL: Record<WeaponId, number> = { ar: 0.006, smg: 0.005, shotgun: 0.018, sniper: 0.014, pistol: 0.01, knife: 0.012, katana: 0.022 };
/** Most the twist builds up to under automatic fire. */
const MAX_SHOT_ROLL = 0.025;
/** Aiming takes this share off the kick: steadier, but the gun still climbs. */
const CLIMB_ADS_DAMP = 0.3;
/** Share of the full climb on a burst's first shot, and how much each following shot adds. */
const CLIMB_FIRST = 0.35, CLIMB_RAMP = 0.25;
const STRAFE_ROLL = 0.011;

export class LocalPlayer {
  readonly ms: MoveState;
  private mover: Mover;
  yaw = 0;
  pitch = 0;
  /** Recoverable view kick (radians) layered on top of yaw/pitch. */
  private kickPitch = 0;
  private kickYaw = 0;
  /** First-person view twist from the last shots (see SHOT_ROLL). */
  private shotRoll = 0;
  /** Viewmodel kick 0..1. */
  recoil = 0;
  weapon: WeaponId = "ar";
  primary: WeaponId = "ar";
  /** The blade in slot 3. */
  melee: MeleeId = "knife";
  /** Index of the current light attack in this blade's combo. */
  swings = -1;
  heavy = false;
  trick = -1;
  private nextBladeAt = 0;
  private cueIndex = 0;
  private inspectQueued = false;
  /** When the blade's inspect (Y) began, or -Infinity. */
  private inspectAt = -Infinity;
  ammo = {} as Record<WeaponId, { mag: number; reserve: number }>;
  reloadStart = 0;
  reloadEnd = 0;
  /** Rounds this reload puts in, and how many are in so far. */
  reloadNeed = 0;
  reloadDone = 0;
  switchEnd = 0;
  /** When the current gun was last fired and drawn (performance.now ms), for the rig's handling. */
  private lastShotAt = -Infinity;
  private drawAt = 0;
  private cadence = new ShotCadence();
  private shotSeq = 0;
  private pendingShots: { shot: number; weapon: WeaponId }[] = [];
  private triggerReleased = true;
  private sprintBlockUntil = 0;
  private burst = 0;
  ads = 0;
  private adsProgress = 0;
  private adsRaising = false;

  /** The drawn gun's quick-scope move over the current raise or drop (visual only). */
  get quickScope() { return quickScope(this.weapon, this.adsProgress, this.adsRaising, this.optic); }
  crouchT = 0;
  /** Peek -1 (left) .. 1 (right), already limited by nearby walls. */
  lean = 0;
  /** Side latched by toggle peeking (setting or touch buttons). */
  private leanLatch = 0;
  /** A peek is wanted (held or latched): peeking aims down sights. */
  private peeking = false;
  grenades = GRENADES_PER_LIFE;
  /** Grenade in hand (C / G held) since, and its fuse burning since (the pin comes out on C). */
  private grenadeAt = 0;
  /** The arm is swinging: the grenade goes when the hand reaches the release point. */
  private releasing = false;
  private fuseAt = 0;
  /** An underhand lob instead of a full throw (no longer bound: right mouse puts the grenade away). */
  lob = false;
  /** Mouse buttons held when the grenade came out: only a fresh click puts it away. */
  private grenadeFireWas = false;
  private grenadeAdsWas = false;
  /** Next fuse tick sound while a cooked grenade is held. */
  private tickAt = 0;
  /** 0..1, eases in while a grenade is in hand: the gun lowers and the grenade comes up. */
  grenadeHold = 0;
  /** Emote being played: the camera pulls out to third person and the gun is put away. */
  emote: EmoteId | null = null;
  /** Which way the body faces while emoting; the camera stays free to orbit it. */
  emoteYaw = 0;
  emoteMenu = false;
  throwAnim = 0;
  alive = false;
  thirdPerson = false;
  private sendAt = 0;
  private pendingLand = 0;
  private landDip = 0;
  /**
   * The view's lag behind a step the feet just took (curbs, sills, a stair's lip): the mover
   * climbs those in one tick, and the view eases the rest of the way instead of jolting.
   */
  private stepEase = 0;
  /** 0..1 through a slide, eased: the view rolls and widens, the gun cants over. */
  slideT = 0;
  /** 0..1 dash blend: snaps in, eases out. */
  dashT = 0;
  private dashQueued = false;
  /** View roll (rad) from strafing. */
  private strafeRoll = 0;
  /** The hip gun trailing the body's movement (view space, m), and its dip on landing. */
  private lagX = 0;
  private lagY = 0;
  private gunDrop = 0;
  /** Jump was held last frame; a press shortly before landing still jumps on landing. */
  private jumpHeld = false;
  private jumpBufferUntil = 0;
  /** Steps walked so far: a foot comes down at every whole one. */
  private steps = 0;
  private bobAmount = 0;
  private swayX = 0;
  private swayY = 0;
  tuck = 0;
  private acc = 0;
  readonly eye = new THREE.Vector3();
  /** Visual position trails physics by one 120 Hz step; shots still use the physical eye. */
  readonly motion = new RenderMotion();
  readonly viewEye = new THREE.Vector3();
  readonly viewQuat = new THREE.Quaternion();
  private viewEuler = new THREE.Euler(0, 0, 0, "YXZ");
  readonly bob = new THREE.Vector2();
  readonly sway = new THREE.Vector2();
  private tppDist = 2.6;
  /** Third person: the camera's eased height and its roll-free turn. */
  private tppY = NaN;
  private tppQuat = new THREE.Quaternion();
  /** 0..1 sprint widening the view. */
  private rush = 0;

  constructor(private game: Game, private R: Rapier, private world: World) {
    this.ms = newMoveState(0, 0, 0);
    this.motion.reset(this.ms);
    this.mover = new Mover(R, world);
    this.resetAmmo();
  }

  dispose() {
    this.mover.dispose();
  }

  private resetAmmo() {
    for (const w of Object.values(WEAPONS)) this.ammo[w.id] = { mag: w.mag, reserve: w.reserve };
  }

  get def() {
    return WEAPONS[this.weapon];
  }

  get reloading() {
    return this.reloadEnd > 0;
  }

  /** How far through the reload (0..1), or -1. */
  get reloadBar() {
    if (!this.reloadEnd) return -1;
    return Math.min(1, (performance.now() - this.reloadStart) / (this.reloadEnd - this.reloadStart));
  }

  /** Where the reload animation is (0..1), or -1: a revolver top-up skips the rounds it doesn't need. */
  get reloadProgress() {
    const t = this.reloadBar;
    return t < 0 ? -1 : reloadClipAt(reloadSkip(this.weapon, this.reloadNeed), t);
  }

  spawn(ev: SpawnEvent) {
    this.mover.teleport(this.ms, ev.x, ev.y, ev.z);
    this.motion.reset(this.ms);
    this.yaw = ev.yaw;
    this.pitch = 0;
    this.kickPitch = this.kickYaw = this.shotRoll = 0;
    this.primary = ev.primary;
    this.melee = ev.melee ?? "knife";
    this.weapon = ev.primary;
    this.swings = this.trick = -1;
    this.heavy = false;
    this.nextBladeAt = this.cueIndex = 0;
    this.inspectAt = -Infinity;
    this.inspectQueued = false;
    this.resetAmmo();
    this.grenades = GRENADES_PER_LIFE;
    this.pendingShots = [];
    this.reloadEnd = 0;
    this.switchEnd = performance.now() + 300;
    this.drawAt = performance.now();
    this.lastShotAt = -Infinity;
    this.grenadeAt = this.fuseAt = this.grenadeHold = 0;
    this.releasing = false;
    this.alive = true;
    this.ads = this.adsProgress = 0;
    this.sendAt = 0;
    this.acc = this.pendingLand = this.landDip = this.stepEase = this.crouchT = this.recoil = this.burst = 0;
    this.lean = this.leanLatch = 0;
    this.dashQueued = false;
    this.slideT = this.dashT = this.strafeRoll = this.lagX = this.lagY = this.gunDrop = this.rush = 0;
    this.jumpBufferUntil = 0;
    audio.slide(false);
    this.peeking = false;
    this.emote = null;
    this.emoteMenu = false;
    this.cadence.reset();
    this.sprintBlockUntil = 0;
    this.triggerReleased = true;
    this.updateView();
  }

  /** Server rejected our position (moved too fast): snap back. */
  correct(x: number, y: number, z: number) {
    this.mover.teleport(this.ms, x, y, z);
    this.acc = 0;
    this.motion.reset(this.ms);
    this.updateView();
  }

  die() {
    this.alive = false;
    this.emote = null;
    this.emoteMenu = false;
    this.lean = this.leanLatch = 0;
    this.motion.reset(this.ms);
    this.reloadEnd = 0;
    this.grenadeAt = this.fuseAt = 0;
    this.releasing = false;
    audio.stopWorking();
    audio.slide(false);
  }

  /** Dashes on the next movement step. */
  dash() {
    this.dashQueued = true;
    this.gunDrop = 0.05;
  }

  cancelActions() {
    // A throw already swinging still goes; one only held doesn't.
    if (this.releasing) this.releaseGrenade(performance.now());
    // Opening a menu or editing the HUD must not turn a held grenade into a throw.
    if (this.grenadeAt) this.game.send("grenade:cook", false);
    this.grenadeAt = this.fuseAt = 0;
    this.triggerReleased = true;
    this.emoteMenu = false;
  }

  onKillScavenge() {
    const a = this.ammo[this.weapon];
    a.reserve = Math.min(this.def.reserve * 2, a.reserve + this.def.mag);
  }

  reconcileAmmo(ev: AmmoEvent) {
    this.pendingShots = this.pendingShots.filter((p) => p.shot > ev.shot);
    const pending = this.pendingShots.filter((p) => p.weapon === ev.weapon).length;
    this.ammo[ev.weapon] = { mag: Math.max(0, ev.mag - pending), reserve: ev.reserve };
  }

  applyLoadout(ev: LoadoutEvent) {
    // A new blade comes straight to hand if the old one was out.
    if (ev.melee && ev.melee !== this.melee) {
      const holding = this.weapon === this.melee;
      this.melee = ev.melee;
      if (holding && this.alive) this.switchTo(ev.melee, performance.now());
    }
    const changed = this.primary !== ev.primary;
    this.primary = ev.primary;
    this.reconcileAmmo(ev);
    if (changed && this.alive) this.switchTo(ev.primary, performance.now());
  }

  get optic() { return useLoadout.getState().optics[this.weapon]; }

  update(dt: number, input: Input, now: number) {
    const s = useSettings.getState();

    // ---- look
    const [lx, ly] = input.consumeLook();
    const sens = 0.0022 * s.sensitivity * zoomSensitivity(s.fov, this.currentFov(), this.ads, s.adsSensitivity);
    // Faster hip turns blend back to the calibrated scope sensitivity as ADS settles.
    const touchScale = input.touch ? ((1.2 - this.ads * 0.2) * 2 * Math.PI) / (Math.max(window.innerWidth, 1) * 0.0022 * TUNING_DEFAULTS.sensitivity) : 1;
    this.yaw -= lx * sens * touchScale;
    this.pitch -= ly * sens * touchScale * (s.invertY ? -1 : 1);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.5, 1.5);
    // Weapon sway lags behind fast mouse movement.
    this.swayX += (THREE.MathUtils.clamp(-lx * 0.0004, -0.03, 0.03) - this.swayX) * Math.min(1, dt * 10);
    this.swayY += (THREE.MathUtils.clamp(ly * 0.0004, -0.03, 0.03) - this.swayY) * Math.min(1, dt * 10);

    if (!this.alive) {
      input.endFrame();
      return;
    }

    // The touch action menu can open the emote picker.
    if (input.consume("EmoteMenu")) this.emoteMenu = !this.emoteMenu;
    if (this.emoteMenu) {
      EMOTES.forEach((emote, i) => {
        if (input.consume(`Digit${i + 1}`) || input.consume(`Emote${i + 1}`)) this.startEmote(emote.id);
      });
    }
    const firePressed = input.consume("TouchFire");
    const jumpPressed = input.consume("TouchJump");
    const firing = input.fire || firePressed;
    const [fwd, right] = input.axes();
    if (this.emote && (fwd || right || jumpPressed || input.jump || input.crouch || firing || input.ads || !this.ms.grounded)) this.endEmote(now);

    // ---- actions
    if (input.consume("KeyV")) {
      this.thirdPerson = !this.thirdPerson;
      useSettings.getState().set({ thirdPerson: this.thirdPerson });
    }
    if (input.consume("Digit1") && this.weapon !== this.primary) this.switchTo(this.primary, now);
    if (input.consume("Digit2") && this.weapon !== "pistol") this.switchTo("pistol", now);
    if (input.consume("Digit3") && this.weapon !== this.melee) this.switchTo(this.melee, now);
    if (input.consume("SwapWeapon")) this.switchTo(this.weapon === "pistol" ? this.primary : "pistol", now);
    // The wheel runs through all three slots, either way.
    const wheel = (input.consume("WheelDown") ? 1 : 0) - (input.consume("WheelUp") ? 1 : 0);
    if (wheel) {
      const slots: WeaponId[] = [this.primary, "pistol", this.melee];
      const at = Math.max(0, slots.indexOf(this.weapon));
      this.switchTo(slots[(at + wheel + slots.length) % slots.length], now);
    }
    const def = this.def;
    const inspectPressed = input.consume("KeyT") || input.consume("KeyY");
    if (inspectPressed && def.melee && !this.grenadeAt && !this.releasing && !this.emote) this.inspectQueued = true;
    // A tap during the draw or a trick plays after the catch. Attacking cancels it.
    if (this.inspectQueued && now >= this.switchEnd && now >= this.nextBladeAt &&
        now - this.lastShotAt >= fireIntervalMs(def) && this.sinceInspect(now) < 0) {
      this.inspectQueued = false;
      this.inspectAt = now;
      this.trick++;
      this.cueIndex = 0;
    }
    if (input.consume("KeyR") && !this.grenadeAt) this.startReload(now);

    // Grenade: pressing C (or G) pulls the pin and the fuse starts burning; hold to aim along the
    // arc, release to throw. A fresh right click puts it away (pin back in, gun up); a fresh left
    // click does too and starts shooting straight away.
    const draw = input.consume("KeyC") || input.consume("KeyG");
    if (draw && this.grenades > 0 && !this.grenadeAt && !this.releasing) {
      this.endEmote(now);
      this.inspectAt = -Infinity;
      this.inspectQueued = false;
      this.grenadeAt = this.fuseAt = now;
      this.grenadeFireWas = firing;
      this.grenadeAdsWas = input.ads;
      this.tickAt = now + 500;
      this.game.send("grenade:cook", true);
      audio.grenadePin();
    }
    if (this.grenadeAt) {
      const click = firing && !this.grenadeFireWas, rightClick = input.ads && !this.grenadeAdsWas;
      this.grenadeFireWas = firing;
      this.grenadeAdsWas = input.ads;
      if (click || rightClick) this.putAwayGrenade();
    }
    if (this.grenadeAt) {
      const held = input.held("KeyC") || input.held("KeyG") || input.held("TouchGrenade");
      const left = this.fuseAt ? GRENADE.fuseMs - (now - this.fuseAt) : Infinity;
      // Like PUBG, hold a cooked grenade too long and it goes off in your hand.
      if (left <= 60) this.throwGrenade(now, true);
      else if (!held) this.throwGrenade(now);
      else if (this.fuseAt && now >= this.tickAt) {
        audio.fuseTick(left < 1000);
        this.tickAt = now + (left < 1000 ? 250 : 500);
      }
    }
    this.throwAnim = Math.max(0, this.throwAnim - dt * THROW_ANIM_RATE);
    if (this.releasing && 1 - this.throwAnim >= THROW_RELEASE) this.releaseGrenade(now);
    this.grenadeHold += ((this.grenadeAt ? 1 : 0) - this.grenadeHold) * Math.min(1, dt * 12);

    // Rounds go in as the reload puts them in: the revolver's one at a time, a magazine at the end.
    if (this.reloadEnd) {
      const a = this.ammo[this.weapon];
      const done = reloadedRounds(this.weapon, this.reloadNeed, Math.min(1, (now - this.reloadStart) / (this.reloadEnd - this.reloadStart)));
      const take = Math.max(0, Math.min(done - this.reloadDone, def.mag - a.mag, a.reserve));
      a.mag += take;
      a.reserve -= take;
      this.reloadDone = done;
      if (now >= this.reloadEnd) this.reloadEnd = 0;
    }

    // ---- movement (fixed substeps for stable collision)
    const wasSprinting = this.ms.sprinting;
    // A blade is swung on the run: attacking with one never drops the sprint.
    const wantsSprint = input.sprint && now > this.sprintBlockUntil && (!firing || !!def.melee) && (!input.ads || !!def.melee);
    const adsHeld = input.ads;
    this.acc += Math.min(dt, 0.1);
    const wasGrounded = this.ms.grounded, wasSliding = this.ms.sliding;
    // A jump pressed just before landing is kept for the landing.
    if (jumpPressed || (input.jump && !this.jumpHeld)) this.jumpBufferUntil = now + JUMP_BUFFER_MS;
    this.jumpHeld = input.jump;
    let jumped = false;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.motion.beforeStep(this.ms);
      const { x, y, z, grounded, vy } = this.ms;
      this.mover.step(this.ms, {
        forward: fwd, right, yaw: this.yaw, jump: input.jump || now < this.jumpBufferUntil, crouch: input.crouch, sprint: wantsSprint,
        ads: this.ads, speedMult: def.moveMult * (1 - Math.abs(this.lean) * 0.2), dash: this.dashQueued, pitch: this.pitch,
      }, STEP);
      this.dashQueued = false;
      if (this.ms.vy > 1 && vy <= 0.5 && !this.ms.grounded) {
        jumped = true;
        this.jumpBufferUntil = 0;
      }
      // A step: on the ground throughout, rising or dropping faster than a walkable slope.
      const dy = this.ms.y - y;
      if (grounded && this.ms.grounded && Math.abs(dy) > 0.02 && Math.abs(dy) > 1.3 * Math.hypot(this.ms.x - x, this.ms.z - z)) {
        this.stepEase = THREE.MathUtils.clamp(this.stepEase - dy, -0.45, 0.45);
      }
    }
    // Eased out in about a tenth of a second.
    this.stepEase *= Math.exp(-dt * 22);
    this.motion.sample(this.ms, this.acc / STEP);
    if (wasSprinting && firing && !def.melee) this.switchEnd = Math.max(this.switchEnd, now + 150);
    if (jumped) audio.jump();
    if (this.ms.sliding !== wasSliding) audio.slide(this.ms.sliding);
    if (this.ms.landSpeed > 0) {
      if (!wasGrounded || this.ms.landSpeed > 4) {
        this.landDip = Math.min(0.16, this.ms.landSpeed * 0.012);
        this.gunDrop = Math.min(0.045, this.ms.landSpeed * 0.005);
        audio.land(Math.min(1, this.ms.landSpeed / 10));
      }
      this.pendingLand = Math.max(this.pendingLand, this.ms.landSpeed);
      this.ms.landSpeed = 0;
    }
    this.landDip = Math.max(0, this.landDip - dt * 0.6);
    this.crouchT += ((input.crouch || this.ms.sliding ? 1 : 0) - this.crouchT) * Math.min(1, dt * 12);
    this.slideT += ((this.ms.sliding ? 1 : 0) - this.slideT) * Math.min(1, dt * (this.ms.sliding ? 14 : 8));
    const dashing = this.ms.dashTime > 0;
    this.dashT += ((dashing ? 1 : 0) - this.dashT) * Math.min(1, dt * (dashing ? 34 : 6));
    // A slide stands a peek back up, as a sprint does.
    this.updateLean(dt, input, s.leanToggle, this.ms.sliding || wantsSprint && fwd >= 0 && Math.hypot(fwd, right) > 0.12);

    // ---- ADS (peeking raises the sights too)
    // A blade has nothing to aim down.
    const adsTarget = (adsHeld || this.peeking) && !def.melee && !this.reloading && !this.grenadeAt && now > this.switchEnd ? 1 : 0;
    const adsRate = 1000 / def.adsMs;
    if (adsTarget !== this.adsProgress) this.adsRaising = adsTarget > this.adsProgress;
    this.adsProgress = THREE.MathUtils.clamp(this.adsProgress + Math.sign(adsTarget - this.adsProgress) * adsRate * dt, 0, 1);
    this.ads = THREE.MathUtils.smoothstep(this.adsProgress, 0, 1);

    // ---- fire
    if (firePressed) this.triggerReleased = true;
    if (!firing) {
      this.triggerReleased = true;
      this.burst = Math.max(0, this.burst - dt * 8);
    }
    this.updateView();
    const heavyPressed = input.consume("HeavyAttack");
    if (def.melee && (heavyPressed || (!input.touch && input.ads))) this.tryMelee(now, true);
    else if (firing) this.tryFire(now);
    if (this.weapon === "knife") this.playBladeCues(now);
    // An empty magazine always reloads by itself (startReload waits out weapon switches).
    if (this.ammo[this.weapon].mag === 0 && !this.reloading && !this.grenadeAt && !this.emote) this.startReload(now);

    // ---- recoil recovery
    const rec = Math.exp(-dt * 11);
    this.kickPitch *= rec;
    this.kickYaw *= rec;
    if (def.melee) {
      // Seconds from the cut; the roll lasts as long whatever the clip's length (a heavy's runs on as looks).
      const fromCut = this.sinceShot(now) - swingSeconds(this.weapon, this.heavy, this.swings) * cutContact(this.weapon, this.swings, this.heavy);
      const span = cutSeconds(this.weapon);
      // The knife's thrust comes from the right, its sweep goes out left and its backhand back right;
      // the katana's backhand goes up to the left and its other cuts carry across to the right.
      const direction = this.heavy ? 0.4 : (this.weapon === "knife" ? [0.2, 1, -1] : [1, -1, -1, -1])[this.swings] ?? 1;
      const pulse = THREE.MathUtils.smoothstep(fromCut, -0.17 * span, 0) * (1 - THREE.MathUtils.smoothstep(fromCut, 0, 0.35 * span));
      this.shotRoll = SHOT_ROLL[this.weapon] * direction * pulse;
    } else this.shotRoll *= Math.exp(-dt * 14);
    this.recoil = Math.max(0, this.recoil - dt * 9);

    // ---- bob / footsteps
    const speed = Math.hypot(this.ms.vx, this.ms.vz);
    const moving = this.ms.grounded && speed > 0.5;
    this.bobAmount += ((moving ? Math.min(1, speed / 6) : 0) - this.bobAmount) * Math.min(1, dt * 8);
    const bobScale = (1 - this.ads * 0.85) * this.bobAmount * (1 - this.slideT);
    // The weight drops onto each foot as it is heard to land, and rides up and over it.
    this.bob.set(Math.sin(this.stride) * 0.012 * bobScale, -(0.5 + 0.5 * Math.cos(2 * this.stride)) * 0.014 * bobScale);
    // The hip gun has weight: it trails a strafe, hangs back on the way up a jump, floats on the way
    // down and dips on landing. Aimed, the sight overlay already shows this (sightMotion).
    const strafe = this.ms.vx * Math.cos(this.yaw) - this.ms.vz * Math.sin(this.yaw);
    this.lagX += (THREE.MathUtils.clamp(-strafe * 0.0016, -0.014, 0.014) - this.lagX) * Math.min(1, dt * 9);
    this.lagY += ((this.ms.grounded ? 0 : THREE.MathUtils.clamp(-this.ms.vy * 0.003, -0.022, 0.018)) - this.lagY) * Math.min(1, dt * 10);
    this.gunDrop *= Math.exp(-dt * 9);
    const hip = 1 - this.ads;
    this.sway.set(this.swayX * (1 - this.ads * 0.7) + this.lagX * hip, this.swayY * (1 - this.ads * 0.7) + (this.lagY - this.gunDrop) * hip);
    // The view leans a touch into a strafe, and rolls over through a slide.
    const roll = -THREE.MathUtils.clamp(strafe / SPRINT_SPEED, -1, 1) * STRAFE_ROLL * hip * (this.ms.grounded ? 1 : 0.5);
    this.strafeRoll += (roll - this.strafeRoll) * Math.min(1, dt * 7);
    const rush = !this.emote && this.ms.sprinting && moving ? 1 : 0;
    this.rush += (rush - this.rush) * Math.min(1, dt * 5);
    if (moving && !this.ms.sliding) {
      const stride = this.ms.sprinting ? 2.6 : input.crouch ? 1.4 : 2.1;
      const step = Math.floor(this.steps);
      this.steps += (speed * dt) / stride;
      if (Math.floor(this.steps) > step) {
        audio.footstep(onStone(this.ms.x, this.ms.z, this.ms.y), undefined, input.crouch ? 0.07 : this.ms.sprinting ? 0.22 : 0.15,
          input.crouch ? 0 : this.ms.sprinting ? 1 : 0.5);
      }
    }

    this.updateView();

    // Pull the gun back when facing a wall closely (FPP).
    const hit = raycastWorld(this.R, this.world, [this.eye.x, this.eye.y, this.eye.z], this.forwardArr(), 1);
    this.tuck += ((hit && hit.distance < 0.75 ? 1 - hit.distance / 0.75 : 0) - this.tuck) * Math.min(1, dt * 10);

    // ---- network
    if (now >= this.sendAt) {
      // Keep to the schedule rather than restarting it from this frame: frame-aligned
      // restarts stretch some gaps to three frames and drop the rate well under 30 Hz.
      this.sendAt += SEND_INTERVAL;
      if (this.sendAt <= now) this.sendAt = now + SEND_INTERVAL;
      this.sendPose();
    }
    input.endFrame();
  }

  /**
   * PUBG-style peek: hold (or toggle) Q / E. Sprinting stands you back up straight; asking to
   * sprint counts too, since peeking aims and aiming would otherwise block the sprint.
   */
  private updateLean(dt: number, input: Input, toggle: boolean, sprintWanted: boolean) {
    const tap = (code: string, side: number, latch: boolean) => {
      if (input.consume(code) && latch) this.leanLatch = this.leanLatch === side ? 0 : side;
    };
    tap("KeyQ", -1, toggle); tap("KeyE", 1, toggle);
    tap("PeekLeft", -1, true); tap("PeekRight", 1, true);
    const held = toggle ? 0 : (input.held("KeyE") ? 1 : 0) - (input.held("KeyQ") ? 1 : 0);
    const sprinting = this.ms.sprinting || sprintWanted;
    if (sprinting) this.leanLatch = 0;
    const target = sprinting ? 0 : held || this.leanLatch;
    this.peeking = target !== 0;
    if (this.peeking) this.endEmote(performance.now());
    const step = LEAN_RATE * dt;
    this.lean += Math.max(-step, Math.min(step, target - this.lean));
    // Snap in immediately when a wall closes in; never let the camera poke through.
    this.lean = clampLean(this.lean, this.ms.x, this.ms.y, this.ms.z, this.yaw, this.crouchT,
      (origin, dir, distance) => raycastWorld(this.R, this.world, origin, dir, distance)?.distance ?? null);
  }

  /** Where in the stride the legs are, in half turns (rad), a foot down at every multiple of pi. */
  get stride() { return this.steps * Math.PI; }

  get leanSide() { return this.leanLatch; }

  private forwardArr(): V3 {
    return aimDir(this.yaw + this.kickYaw, this.pitch + this.kickPitch);
  }

  updateView() {
    // A slide lays the body back along the ground: the eye goes down with the drawn head.
    const eyeH = EYE_HEIGHT + (CROUCH_EYE_HEIGHT - EYE_HEIGHT) * this.crouchT + (SLIDE_EYE_HEIGHT - CROUCH_EYE_HEIGHT) * this.slideT;
    const [lx, ly, lz] = leanOffset(this.lean, this.yaw, this.crouchT, eyeH);
    this.eye.set(this.ms.x + lx, this.ms.y + eyeH + ly - this.landDip + this.bob.y * 0.4, this.ms.z + lz);
    this.viewEye.copy(this.motion.position);
    this.viewEye.x += lx; this.viewEye.z += lz;
    this.viewEye.y += eyeH + ly - this.landDip + this.bob.y * 0.4 + this.stepEase;
    this.viewQuat.setFromEuler(this.viewEuler.set(this.pitch + this.kickPitch, this.yaw + this.kickYaw,
      -this.lean * LEAN_ROLL + this.strafeRoll + this.slideT * SLIDE_ROLL + this.shotRoll));
  }

  currentFov() {
    const base = useSettings.getState().fov;
    const target = opticFov(this.weapon, this.optic, base);
    // Speed widens the view; aiming takes that back, so a zoom stays exact.
    const speed = this.rush * (this.thirdPerson ? TPP_SPRINT_FOV : FPP_SPRINT_FOV) + this.slideT * SLIDE_FOV + this.dashT * DASH_FOV;
    return base + (target - base) * this.ads + speed * (1 - this.ads);
  }

  get scoped() {
    return OPTICS[this.optic].zoom > 1 && this.ads > SCOPE_UP && this.alive;
  }

  /**
   * Aiming looks through the sight itself: always for magnified optics, and in third person
   * for a red dot too, whose dot only makes sense seen through its glass.
   */
  get throughSight() {
    return this.scoped || (this.thirdPerson && !this.emote && this.optic === "red-dot" && this.ads > 0.5 && this.alive);
  }

  /** Where the camera sits and looks (FPP eye, or over-the-shoulder in TPP). */
  camera(cam: THREE.PerspectiveCamera, dt: number, eye = this.viewEye) {
    if (!this.thirdPerson && !this.emote || this.throughSight) {
      cam.position.copy(eye);
      cam.quaternion.copy(this.viewQuat);
      return;
    }
    // Third person follows the body, not the first-person head: no head bob or lean roll, and
    // steps up and down ease in instead of jolting the view.
    const view = this.tppQuat.setFromEuler(this.viewEuler.set(this.pitch + this.kickPitch, this.yaw + this.kickYaw, 0));
    const y = eye.y - this.bob.y * 0.4;
    if (!(Math.abs(y - this.tppY) < 1)) this.tppY = y;
    else this.tppY += (y - this.tppY) * Math.min(1, dt * 14);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(view);
    const rightV = new THREE.Vector3(1, 0, 0).applyQuaternion(view);
    // An emote is framed from straight behind the camera's orbit, a little further out.
    const pivot = eye.clone().addScaledVector(rightV, this.emote ? 0 : 0.55 - this.ads * 0.1);
    pivot.y = this.tppY + 0.12;
    const shoulder = pivot.clone().sub(eye);
    const shoulderLength = shoulder.length();
    shoulder.normalize();
    const shoulderHit = raycastWorld(this.R, this.world, eye.toArray() as V3, shoulder.toArray() as V3, shoulderLength + 0.15);
    if (shoulderHit) pivot.copy(eye).addScaledVector(shoulder, Math.max(0, shoulderHit.distance - 0.15));
    const want = this.emote ? 3.2 : 2.6 - this.ads * 1.2;
    const back = fwd.clone().negate();
    const hit = raycastWorld(this.R, this.world, [pivot.x, pivot.y, pivot.z], [back.x, back.y, back.z], want + 0.3);
    const allowed = hit ? Math.max(0, hit.distance - 0.3) : want;
    // Snap in when blocked, ease out when clear.
    this.tppDist = allowed < this.tppDist ? allowed : this.tppDist + (allowed - this.tppDist) * Math.min(1, dt * 4);
    cam.position.copy(pivot).addScaledVector(back, this.tppDist);
    cam.quaternion.copy(view);
  }

  switchTo(w: WeaponId, now: number) {
    if (!this.alive || (w !== this.primary && w !== "pistol" && w !== this.melee) || w === this.weapon) return;
    this.endEmote(now);
    this.weapon = w;
    this.swings = -1;
    this.cueIndex = 0;
    this.heavy = false;
    this.inspectAt = -Infinity;
    this.inspectQueued = false;
    this.reloadEnd = 0;
    this.switchEnd = now + WEAPONS[w].equipMs;
    this.drawAt = now;
    this.lastShotAt = -Infinity;
    this.adsProgress = this.ads = 0;
    this.kickPitch = this.kickYaw = this.burst = this.shotRoll = 0;
    this.cadence.reset();
    this.sendPose();
    audio.stopWorking();
    if (WEAPONS[w].melee) audio.bladeDraw(w);
    else audio.switchWeapon();
  }

  startReload(now: number) {
    const a = this.ammo[this.weapon];
    if (this.reloading || a.mag >= this.def.mag || a.reserve <= 0 || now < this.switchEnd) return;
    this.endEmote(now);
    this.reloadNeed = reloadNeed(this.weapon, a.mag, a.reserve);
    this.reloadDone = 0;
    const ms = reloadMs(this.weapon, this.reloadNeed);
    this.reloadStart = now;
    this.reloadEnd = now + ms;
    this.sendPose();
    this.game.send("reload", {});
    audio.stopWorking();
    audio.reload(this.weapon, ms / 1000, undefined, this.reloadNeed);
  }

  private tryFire(now: number) {
    const def = this.def;
    if (def.melee) return this.tryMelee(now);
    // A fresh trigger pull stops the revolver's reload, keeping the rounds already loaded.
    const interrupt = this.reloading && this.weapon === "pistol" && this.triggerReleased && this.ammo.pistol.mag > 0;
    if (now < this.switchEnd || (this.reloading && !interrupt) || this.grenadeAt || this.releasing) return;
    if (!def.auto && !this.triggerReleased) return;
    const interval = fireIntervalMs(def);
    if (!this.cadence.ready(now, interval)) return;
    if (this.game.matchEnded) return;
    if (interrupt) {
      this.reloadEnd = 0;
      audio.stopWorking();
    }
    const a = this.ammo[this.weapon];
    if (a.mag <= 0) {
      if (this.triggerReleased) audio.dryFire();
      this.triggerReleased = false;
      this.startReload(now);
      return;
    }
    this.triggerReleased = false;
    this.cadence.record(now, interval, def.auto);
    this.sprintBlockUntil = now + 250;
    this.lastShotAt = now;
    a.mag--;

    const eye: V3 = [this.eye.x, this.eye.y, this.eye.z];
    const aim = this.aimFrom(eye, def.range);
    const cone = this.spread;
    const dirs = Array.from({ length: def.pellets }, () => spreadDir(aim, cone));
    // What each pellet meets on screen: the server checks these claims against its own rewind.
    const traces = dirs.map((dir) => this.game.traceFrom(eye, dir, def.range));
    const claims = traces.map((t) => t.target ? { id: t.target.id, part: t.part, dist: Math.round(t.distance * 1000) / 1000 } : null);
    this.sendPose();
    const shot = ++this.shotSeq;
    this.pendingShots.push({ shot, weapon: this.weapon });
    this.game.send("fire", { weapon: this.weapon, shot, viewTime: this.game.viewTime(), origin: eye, dirs, claims });
    this.game.onLocalShot(this.weapon, eye, dirs, traces);
    // The last round goes straight into a reload, whose own pump chambers the next.
    if (a.mag > 0) audio.cycle(this.weapon);

    this.applyRecoil(def);
    const twist = SHOT_ROLL[this.weapon] * (0.6 + Math.random() * 0.4) * (1 - this.ads * 0.6) * (Math.random() < 0.5 ? -1 : 1);
    this.shotRoll = THREE.MathUtils.clamp(this.shotRoll + twist, -MAX_SHOT_ROLL, MAX_SHOT_ROLL);
    this.recoil = 0.65;
    this.burst++;
  }

  /**
   * Where the crosshair points, from the character's eye: along the view in first person; in third
   * person, at what the camera's crosshair sees (out to `range`).
   */
  private aimFrom(eye: V3, range: number): V3 {
    const aim = aimDir(this.yaw + this.kickYaw, this.pitch + this.kickPitch);
    if (!this.thirdPerson || this.throughSight) return aim;
    this.camera(this.game.camera, 0, this.eye);
    const cam = this.game.camera.position;
    const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.game.camera.quaternion);
    const target = this.game.traceFrom([cam.x, cam.y, cam.z], [camDir.x, camDir.y, camDir.z], range, true).point;
    const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return [d[0] / l, d[1] / l, d[2] / l];
  }

  /**
   * A blade swing: held, it keeps swinging at its rate. The server decides what it strikes (see
   * MatchRoom.melee); the swing itself plays at once, forehand and backhand by turns.
   */
  private tryMelee(now: number, heavy = false) {
    const def = this.def;
    if (now < this.switchEnd || this.grenadeAt || this.releasing || this.game.matchEnded) return;
    const lightInterval = fireIntervalMs(def);
    if (now < this.nextBladeAt || !this.cadence.ready(now, lightInterval)) return;
    if (heavy) {
      this.nextBladeAt = now + def.melee!.heavy.intervalMs;
      this.cadence.reset();
    } else {
      this.nextBladeAt = now + lightInterval * 0.75;
      this.cadence.record(now, lightInterval, true);
    }
    if (!heavy) this.swings = nextSwing(this.weapon, this.swings, this.sinceShot(now), this.heavy);
    this.heavy = heavy;
    this.lastShotAt = now;
    this.inspectAt = -Infinity;
    this.inspectQueued = false;
    const eye: V3 = [this.eye.x, this.eye.y, this.eye.z];
    const dir = this.aimFrom(eye, def.melee!.range * 4);
    this.sendPose();
    this.game.send("melee", { weapon: this.weapon as MeleeId, blow: heavy ? "heavy" : "light", swing: Math.max(0, this.swings), viewTime: this.game.viewTime(), origin: eye, dir } satisfies MeleeMsg);
    audio.swing(this.weapon, undefined, this.swings, heavy);
  }

  /**
   * One shot's kick on the view. The `recoilClimb` share stays and the player pulls the mouse
   * down against it: held down, an automatic walks steadily up; a single-shot gun is brought back
   * down after each shot. An automatic's first shots climb less, so tapping stays accurate. The
   * rest is a punch that springs back.
   */
  applyRecoil(def: (typeof WEAPONS)[WeaponId], random: () => number = Math.random) {
    const damp = (1 - this.ads * CLIMB_ADS_DAMP) * (this.crouchT > 0.5 ? 0.85 : 1);
    const up = ((def.recoilUp * Math.PI) / 180) * damp * (0.9 + random() * 0.2);
    const side = ((def.recoilSide * Math.PI) / 180) * damp * (random() * 2 - 1) * 0.7;
    const ramp = def.auto ? Math.min(1, CLIMB_FIRST + CLIMB_RAMP * this.burst) : 1;
    const stays = def.recoilClimb * ramp;
    this.pitch = THREE.MathUtils.clamp(this.pitch + up * stays, -1.5, 1.5);
    this.yaw += side * stays;
    this.kickPitch += up * (1 - stays);
    this.kickYaw += side * (1 - stays);
  }

  /** The grenade in hand goes back in the pocket unthrown, its fuse stopped: the gun comes back up. */
  private putAwayGrenade() {
    this.grenadeAt = this.fuseAt = 0;
    this.lob = false;
    this.game.send("grenade:cook", false);
  }

  /** Starts the throw of the grenade in hand, or with `drop` lets it fall (it has cooked off). */
  private throwGrenade(now: number, drop = false) {
    this.grenadeAt = 0;
    this.throwAnim = drop ? 0 : 1;
    if (drop) this.releaseGrenade(now, true);
    else this.releasing = true;
  }

  /** The grenade leaves the hand: from where the hand is now, where the mouse points now. */
  private releaseGrenade(now: number, drop = false) {
    const fuse = this.fuseAt ? GRENADE.fuseMs - (now - this.fuseAt) : GRENADE.fuseMs;
    this.releasing = false;
    this.fuseAt = 0;
    if (this.grenades <= 0) return;
    this.grenades--;
    const { origin, dir, power, vel } = this.grenadeThrow();
    // The server throws it with the speed it was last told of: this one, so it goes where the arc did.
    this.sendPose();
    this.game.send("grenade", { origin, dir, power: drop ? 0 : power } satisfies GrenadeMsg);
    if (drop) return;
    audio.grenadeThrow();
    this.game.grenadeThrown(origin, vel, fuse / 1000);
  }

  /** Where a throw leaves the hand, which way and how hard: shared by the throw and its aiming arc. */
  grenadeThrow() {
    const dir = aimDir(this.yaw, this.pitch + 0.2), power = this.lob ? GRENADE.lobPower : 1;
    return {
      origin: this.handGrenade ?? [this.eye.x, this.eye.y - 0.1, this.eye.z] as V3,
      dir, power,
      vel: grenadeVelocity(dir, power, [this.ms.vx, this.ms.vy, this.ms.vz], !this.ms.grounded),
    };
  }

  get cooked() { return this.fuseAt > 0; }
  /** Where the throwing hand lets go of the grenade it holds, set by the game each frame it's shown. */
  handGrenade: V3 | null = null;
  /** When the grenade in hand was drawn (its pin pulled), or 0. */
  get drawnGrenadeAt() { return this.grenadeAt; }

  /** Grenade in hand: whether it will be lobbed, and the fuse left (ms) once cooked. */
  grenadeAim(now: number) {
    if (!this.grenadeAt || !this.alive) return null;
    return { lob: this.lob, fuse: this.fuseAt ? Math.max(0, GRENADE.fuseMs - (now - this.fuseAt)) : null };
  }

  /** Plays an emote while standing on the ground; the character turns to face the camera. */
  startEmote(id: EmoteId) {
    this.emoteMenu = false;
    if (!this.alive || !this.ms.grounded || this.reloading || this.grenadeAt || id === this.emote) return;
    if (!this.emote) this.emoteYaw = this.yaw + Math.PI;
    this.inspectAt = -Infinity;
    this.inspectQueued = false;
    this.emote = id;
    this.adsProgress = this.ads = 0;
    this.game.send("emote", id);
  }

  /** Stops an emote and brings the gun back up. */
  endEmote(now: number) {
    if (!this.emote) return;
    this.emote = null;
    this.drawAt = now;
    this.switchEnd = Math.max(this.switchEnd, now + EMOTE_DRAW_MS);
    this.game.send("emote", "idle");
  }

  /** Seconds since the last shot / since the current gun was drawn. */
  sinceShot(now: number) { return (now - this.lastShotAt) / 1000; }
  sinceDraw(now: number) { return (now - this.drawAt) / 1000; }
  private playBladeCues(now: number) {
    // A blade's draw runs past the equip time until it attacks or inspects.
    const drawing = now < this.drawAt + 1000 * drawSeconds(this.weapon) && this.drawAt > this.inspectAt && this.drawAt > this.lastShotAt;
    if (!drawing && !Number.isFinite(this.inspectAt)) return;
    const cues = bladeCues(this.weapon, this.trick, drawing);
    if (!cues) return;
    const phase = drawing ? (now - this.drawAt) / (1000 * drawSeconds(this.weapon))
      : (now - this.inspectAt) / (1000 * inspectSeconds(this.weapon, this.trick));
    while (this.cueIndex < cues.length && cues[this.cueIndex][0] <= phase) {
      const [at, cue] = cues[this.cueIndex++];
      if (phase - at < 0.18) audio.bladeCue(cue);
    }
  }

  /** Seconds into the blade's inspect, or -1 when none plays. */
  sinceInspect(now: number) {
    const t = (now - this.inspectAt) / 1000;
    return t >= 0 && t < inspectSeconds(this.weapon, this.trick) ? t : -1;
  }

  /** How far into aiming the chosen sight is up and fully accurate: early for a red dot, once the view is through a scope. */
  private get sightUp() {
    return this.optic === "red-dot" ? RED_DOT_UP : OPTICS[this.optic].zoom > 1 ? SCOPE_UP : 1;
  }

  /** Shared by firing and the HUD so the displayed cone includes burst bloom. */
  get spread() {
    const moving = Math.min(1, Math.hypot(this.ms.vx, this.ms.vz) / 5);
    return currentSpread(this.def, this.ads, moving, !this.ms.grounded, this.crouchT > 0.5, this.sightUp)
      * (1 + Math.min(this.burst, 6) * 0.025);
  }

  private sendPose() {
    const flags = (this.crouchT > 0.5 || this.ms.sliding ? F_CROUCH : 0) | (this.ads > 0.5 ? F_ADS : 0) | (this.ms.sprinting ? F_SPRINT : 0)
      | (this.ms.grounded ? F_GROUNDED : 0) | (this.ms.sliding ? F_SLIDE : 0) | (this.ms.dashTime > 0 ? F_DASH : 0)
      | (this.reloading ? F_RELOADING | (reloadSkip(this.weapon, this.reloadNeed) << F_RELOAD_SKIP_SHIFT) : 0);
    const msg: PoseMsg = {
      x: round(this.ms.x), y: round(this.ms.y), z: round(this.ms.z),
      yaw: round(this.emote ? this.emoteYaw : this.yaw), pitch: round(this.pitch),
      vx: round(this.ms.vx), vy: round(this.ms.vy), vz: round(this.ms.vz),
      flags, weapon: this.weapon, lean: round(this.lean),
    };
    if (this.pendingLand > 0) {
      msg.land = round(this.pendingLand);
      this.pendingLand = 0;
    }
    this.game.send("pose", msg);
  }
}

const round = (v: number) => Math.round(v * 1000) / 1000;
