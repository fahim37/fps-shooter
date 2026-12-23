import * as THREE from "three";
import type { GameRoom } from "../net/session";
import { ServerClock } from "../net/clock";
import { loadCharacter, type CharacterTemplate } from "../assets/characters";
import { EJECTION, loadWeapons, type WeaponTemplates } from "../assets/weapons";
import { CharacterRig, type RigState } from "../player/CharacterRig";
import { getMap } from "../../shared/map/maps";
import { lineOfSight, raycastWorld, type Rapier, type World } from "../../shared/physics";
import { DASH_MAX, INTERP_DELAY_MS, MAX_SHIELD, RESPAWN_MS, type GameMode } from "../../shared/constants";
import { GRENADE, WEAPONS, type MeleeId, type WeaponId } from "../../shared/weapons";
import { GRENADE_RADIUS, GRENADE_STEP_HZ, grenadeFlight, nearestSurface, type GrenadeFlight } from "../../shared/grenade";
import { spreadRadius } from "../../shared/aim";
import type { MatchState } from "../../shared/schema";
import type { AmmoEvent, DamagedEvent, ExplosionEvent, GrenadeHitEvent, HitConfirm, KillEvent, LoadoutEvent, Pong, ShotEvent, SpawnEvent, SpotEvent, SwingEvent } from "../../shared/messages";
import { F_SLIDE } from "../../shared/messages";
import { loadClientWorld } from "./physics";
import { LocalPlayer } from "./local";
import { ThrownGrenades } from "./thrownGrenades";
import { createHandGrenade } from "./grenadeModel";
import { GrenadeArc } from "./grenadeArc";
import { GrenadeArm, THROW_RELEASE } from "../player/grenadeHold";
import { RemotePlayer } from "./remotes";
import { Input } from "./input";
import { Effects } from "./effects";
import { audio, WHIZ_RANGE } from "./audio";
import { hud, useHud } from "./hud";
import { PRESETS, useSettings } from "../settings";
import { enemyAlongRay } from "./targeting";
import { useLoadout } from "../loadout";
import { DeathCamera } from "./deathcam";
import { bearingYaw, liveView, THREAT_MS, addThreat, mapRelation, relativeBearing, type MapPlayer } from "./minimap";
import { buildSquad } from "./squad";
import { liveSpots, screenSpot } from "./spots";
import { pickSpot, SPOT_COOLDOWN_MS, type SpotTarget } from "../../shared/spot";
import { drawInFront } from "../player/inFront";
import { updateSightMotion } from "./sightMotion";

const _ejectAt = new THREE.Vector3();
const _ejectTurn = new THREE.Quaternion();
const _ejectCarry = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _viewProjection = new THREE.Matrix4();
/** Covers a character with arms and gun out, peeking or emoting, around its waist. */
const _bounds = new THREE.Sphere(new THREE.Vector3(), 1.9);
const _spot = new THREE.Vector3(), _spotDir = new THREE.Vector3();
const _dashPosition = new THREE.Vector3(), _dashVelocity = new THREE.Vector3();
/** After a dash, how long the next press is ignored and the server's count of dashes is not yet believed (ms). */
const DASH_LOCK_MS = 700;
/** Keep the map introduction readable even when all assets are already cached. */
const MIN_MAP_LOADING_MS = 1000;
/** A dash's wake is drawn for players within this far (m); past it the streaks are smaller than a pixel. */
const WAKE_RANGE = 70;
/** How strongly your own dash ribbon is drawn (others' are 1): at full it hides what you dashed away from. */
const OWN_RIBBON = 0.5;
const _toHand = new THREE.Vector3();
const _release = new THREE.Vector3();

/** How far off (m) a blast still shakes the camera. */
const SHAKE_REACH = 28;
/** Bullet strikes heard per shot, and from how far (m). */
const IMPACT_SOUNDS = 2;
const IMPACT_EARSHOT = 45;
/** A shooter this close (m) drowns out their own bullets going by. */
const WHIZ_MIN_SHOOTER = 5;
const _whizFrom = new THREE.Vector3();
const _whizAlong = new THREE.Vector3();
const _whizTo = new THREE.Vector3();
const _whizAt = new THREE.Vector3();

/** Outfit tints (TEAM_COLORS): allies and you are blue, opponents red, whatever your team. */
const ALLY_TINT = 1;
const ENEMY_TINT = 2;

type V3 = [number, number, number];

/** Owns one match's input, simulation, network subscriptions and scene objects. */
/** Muzzle flash size by gun, when not the usual: the anti-materiel sniper flashes big. */
const FLASH_SIZE: Partial<Record<WeaponId, number>> = { sniper: 1.5 };

export class Game {
  readonly clock = new ServerClock();
  /**
   * The server time remote players were last posed and drawn at: what is on screen when the
   * trigger is pulled, and so the time a shot asks the server to rewind them to. A shot is fired
   * before this frame poses anyone, so it is last frame's; the clock has moved on by a frame since,
   * which at 30 FPS put a sprinting target a quarter of a metre off where it was drawn.
   */
  shownTime = 0;
  /** The time a shot fired now asks the server to rewind targets to (see shownTime). */
  viewTime() {
    return this.shownTime || this.clock.now() - INTERP_DELAY_MS;
  }
  readonly input: Input;
  readonly remotes = new Map<string, RemotePlayer>();
  readonly effects = new Effects();
  local: LocalPlayer | null = null;
  private R!: Rapier;
  private world: World | null = null;
  private template!: CharacterTemplate;
  private weapons!: WeaponTemplates;
  private fpp: CharacterRig | null = null;
  private tpp: CharacterRig | null = null;
  private rigKey = "";
  private pendingSpawn: SpawnEvent | null = null;
  private initializedPlayer = false;
  private awaitingSpawnState = false;
  private disposed = false;
  private cleanup: (() => void)[] = [];
  private pingAt = 0;
  private hudAt = 0;
  private averageFrameTime = 1 / 60;
  /** Slowest frame of the current / last full second, for the FPS meter. */
  private worstFrame = { current: 0, last: 1 / 60, elapsed: 0 };
  private killSeq = 0;
  private killer = "";
  private deathCamera = new DeathCamera();
  private thrown: ThrownGrenades;
  /** The aiming line shown while a grenade is held, and the flight it last showed. */
  private arc = new GrenadeArc();
  private aimed: { origin: V3; vel: V3; path: GrenadeFlight } | null = null;
  private handGrenade = createHandGrenade();
  private grenadeArm = new GrenadeArm();
  /** When the pin of the grenade in hand was pulled. */
  private pinAt = -Infinity;
  /** Camera shake from nearby explosions, 0..1. */
  private shake = 0;
  private markSeq = 0;
  /** No marking an enemy (Z) again before this. */
  private spotAt = 0;

  constructor(readonly room: GameRoom, readonly scene: THREE.Scene, readonly camera: THREE.PerspectiveCamera, element: HTMLElement) {
    useHud.setState({ ...useHud.getInitialState(), myId: room.sessionId, code: room.roomId, conn: "connected" });
    this.input = new Input(element);
    this.input.touch = matchMedia("(pointer: coarse)").matches;
    hud().set({ mobilePortrait: this.input.touch && window.innerHeight > window.innerWidth });
    this.input.attach();
    useLoadout.getState().hydrate();
    this.thrown = new ThrownGrenades(scene);
    this.scene.add(this.effects.group, this.arc.group, this.handGrenade.group);
    // In first person it is drawn ahead of the world with the hand round it.
    drawInFront(this.handGrenade.group, () => !!this.fpp?.object.visible);
    this.bindRoom();
  }

  get matchEnded() { return this.room.state?.phase === "ended"; }

  async init() {
    const loadingStartedAt = performance.now();
    // Capture spawn messages while assets load; initial state also recovers a missed join message.
    const map = getMap(this.room.state?.map);
    audio.setMap(map.id);
    const physics = await loadClientWorld(map);
    if (this.disposed) { physics.world.free(); return; }
    this.R = physics.R;
    this.world = physics.world;
    hud().set({ loading: 0.35 });
    [this.template, this.weapons] = await Promise.all([loadCharacter(), loadWeapons()]);
    if (this.disposed) return;
    const remaining = MIN_MAP_LOADING_MS - (performance.now() - loadingStartedAt);
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
    if (this.disposed) return;
    this.local = new LocalPlayer(this, this.R, this.world);
    this.local.thirdPerson = useSettings.getState().thirdPerson;
    if (this.pendingSpawn) this.spawn(this.pendingSpawn);
    this.syncState(this.room.state);
    hud().set({ ready: true, loading: 1, touch: this.input.touch });
  }

  /** Puts everything you can take up in your hands once, so its models are in the scene before the match shows. */
  takeUpEverything() {
    if (!this.local) return;
    for (const rig of [this.fpp, this.tpp]) {
      for (const id of Object.keys(WEAPONS) as WeaponId[]) rig?.setWeapon(id);
      rig?.setWeapon(this.local.weapon);
    }
  }

  send(type: string, message: unknown) {
    if (!this.disposed && hud().conn === "connected") this.room.send(type, message);
  }

  resume(fullscreen = false) {
    audio.unlock();
    hud().set({ menu: false, loadoutOpen: false, customizingControls: false });
    this.input.enabled = !hud().mobilePortrait;
    this.input.requestLock(fullscreen);
  }

  openLoadout() {
    this.input.releaseAll();
    this.local?.cancelActions();
    hud().set({ loadoutOpen: true, menu: false, customizingControls: false });
    this.input.enabled = false;
    this.input.exitLock();
  }

  private bindRoom() {
    const room = this.room;
    const state = (s: MatchState) => this.syncState(s);
    const drop = () => { this.input.releaseAll(); hud().set({ conn: "reconnecting" }); };
    const reconnect = () => { hud().set({ conn: "connected", error: "" }); this.pingAt = 0; };
    const leave = () => { this.input.exitLock(); hud().set({ conn: "left", error: "Connection closed. Return to the lobby to join again." }); };
    const error = (_code: number, message?: string) => hud().set({ conn: "error", error: message ?? "Connection failed." });
    room.onStateChange(state); room.onDrop(drop); room.onReconnect(reconnect); room.onLeave(leave); room.onError(error);
    this.cleanup.push(() => {
      room.onStateChange.remove(state); room.onDrop.remove(drop); room.onReconnect.remove(reconnect);
      room.onLeave.remove(leave); room.onError.remove(error);
    });
    this.cleanup.push(
      room.onMessage<SpawnEvent>("spawn", (ev) => this.spawn(ev)),
      room.onMessage<{ x: number; y: number; z: number }>("correct", (ev) => this.local?.correct(ev.x, ev.y, ev.z)),
      room.onMessage<Pong>("pong", (ev) => this.clock.onPong(ev.c, ev.s)),
      room.onMessage<AmmoEvent>("ammo", (ev) => this.local?.reconcileAmmo(ev)),
      room.onMessage<LoadoutEvent>("loadout", (ev) => this.local?.applyLoadout(ev)),
      room.onMessage<ShotEvent>("shot", (ev) => this.remoteShot(ev)),
      room.onMessage<SwingEvent>("swing", (ev) => this.remoteSwing(ev)),
      room.onMessage<SpotEvent>("spotted", (ev) => this.onSpotted(ev)),
      room.onMessage<{ ms: number }>("marked", (ev) => { hud().set({ markedUntil: performance.now() + ev.ms }); audio.marked(); }),
      room.onMessage<HitConfirm>("hit", (ev) => {
        hud().set({ hitmarker: { at: performance.now(), blade: ev.backstab !== undefined, head: ev.part === "head", kill: ev.killed, confirmed: true, damage: ev.damage } });
        if (ev.backstab !== undefined) audio.slash(ev.backstab);
        if (ev.backstab) hud().set({ announce: { text: "BACKSTAB", at: performance.now() } });
        if (!ev.killed) audio.hitmarker(ev.part === "head");
        if (ev.point && ev.dir) this.confirmedBlood(ev.point, ev.dir, ev.part === "head");
      }),
      room.onMessage<DamagedEvent>("damaged", (ev) => {
        const now = performance.now();
        // Falls and your own grenade hurt without pointing at anyone.
        const threats = ev.attacker && ev.kind !== "fall"
          ? addThreat(hud().threats, { key: ev.attacker, from: ev.from, at: now, damage: ev.damage, kind: ev.kind === "explosion" ? "explosion" : "bullet" })
          : hud().threats;
        hud().set({ hp: ev.hp, regenerating: false, hurtAt: now, threats });
        audio.hurt();
      }),
      room.onMessage<KillEvent>("kill", (ev) => this.onKill(ev)),
      room.onMessage<ExplosionEvent>("explosion", (ev) => {
        const p = new THREE.Vector3(ev.x, ev.y, ev.z);
        this.effects.explosion(p); audio.explosion(p);
        this.shake = Math.max(this.shake, 1 - this.camera.position.distanceTo(p) / SHAKE_REACH);
      }),
      room.onMessage<GrenadeHitEvent>("grenade:hit", (ev) => audio.grenadeHit(new THREE.Vector3(ev.x, ev.y, ev.z), ev.speed)),
      room.onMessage<{ text: string; sub?: string }>("announce", (ev) => hud().set({ announce: { ...ev, at: performance.now() } })),
    );
  }

  private spawn(ev: SpawnEvent) {
    if (!this.local) { this.pendingSpawn = ev; return; }
    // Every match starts with the butterfly knife; a blade picked in the lobby lasts for that match only.
    useLoadout.getState().chooseMelee(ev.melee ?? "knife");
    this.pendingSpawn = null;
    this.initializedPlayer = true;
    this.awaitingSpawnState = true;
    this.killer = "";
    this.local.spawn(ev);
    this.local.updateView();
    this.deathCamera.start(this.local.eye, null);
    hud().set({ alive: true, markedUntil: 0, hp: 100, shield: MAX_SHIELD, shieldAt: 0, regenerating: false, hurtAt: 0, threats: [], killedBy: null, respawnAt: 0, killerMarker: null, deathCam: "environment" });
  }

  private syncLife(alive: boolean) {
    // Spawn messages arrive before the state patch. Ignore the previous life's
    // dead snapshot until replication acknowledges the new live player.
    if (alive) this.awaitingSpawnState = false;
    else if (!this.awaitingSpawnState && this.local?.alive) this.local.die();
  }

  private syncState(state: MatchState) {
    if (!state?.players || this.disposed) return;
    if (!this.clock.synced && state.serverTime) this.clock.offset = state.serverTime - performance.now();
    const me = state.players.get(this.room.sessionId);
    if (me && this.local) {
      if (!this.initializedPlayer && me.alive) this.spawn({ x: me.x, y: me.y, z: me.z, yaw: me.yaw, primary: me.primary as WeaponId, melee: me.melee as MeleeId });
      this.syncLife(me.alive);
      const key = `${me.team}`;
      if (key !== this.rigKey) {
        this.fpp?.dispose(); this.tpp?.dispose();
        // Your own outfit is always blue; opponents are always red (see the remotes below).
        this.fpp = new CharacterRig(this.template, this.weapons, ALLY_TINT, "fpp", true);
        this.tpp = new CharacterRig(this.template, this.weapons, ALLY_TINT, "tpp", true);
        this.scene.add(this.fpp.object, this.tpp.object);
        this.rigKey = key;
      }
    }
    if (this.local) {
      state.players.forEach((p, id) => {
        if (id === this.room.sessionId) return;
        let remote = this.remotes.get(id);
        if (!remote) { remote = new RemotePlayer(id); this.remotes.set(id, remote); }
        remote.name = p.name;
        remote.protectedUntil = p.protectedUntil;
        remote.team = p.team;
        const ally = mapRelation(id, p.team, this.room.sessionId, me?.team ?? 0, state.mode as GameMode) === "ally";
        remote.ensureRig(this.template, this.weapons, ally ? ALLY_TINT : ENEMY_TINT, this.scene);
        remote.setWeapon(p.weapon as WeaponId);
        remote.push(state.serverTime, p);
      });
      for (const [id, remote] of this.remotes) {
        if (!state.players.has(id)) { remote.dispose(); this.remotes.delete(id); }
      }
    }
    // Only a streak raises the shield mid-life; the refill at spawn comes with a streak of 0.
    const shieldBack = !!me && me.shield > hud().shield && me.streak > 0;
    if (shieldBack) audio.shieldUp();
    // The server may not have heard of a dash just made: until it has, the dash stays spent here.
    const dash = performance.now() - this.dashAt < DASH_LOCK_MS ? Math.min(hud().dash, me?.dash ?? DASH_MAX) : me?.dash ?? DASH_MAX;
    const dashBack = dash > hud().dash && !!me && me.streak > 0;
    if (dashBack) audio.dashReady();
    hud().set({
      dash, dashKills: me?.dashKills ?? 0, dashReadyAt: dashBack ? performance.now() : hud().dashReadyAt,
      myTeam: me?.team ?? 0, hp: me?.hp ?? 100, protectedUntil: me?.protectedUntil ?? 0,
      shield: me?.shield ?? MAX_SHIELD, shieldAt: shieldBack ? performance.now() : hud().shieldAt,
      regenerating: !!me?.alive && me.hp < 100 && me.hp >= hud().hp && (hud().regenerating || me.hp > hud().hp),
      mode: state.mode as GameMode, phase: state.phase, phaseEndsAt: state.phaseEndsAt,
      team1: state.team1, team2: state.team2, scoreLimit: state.scoreLimit, winner: state.winner,
      roomName: state.roomName,
      squad: this.stable("squad", buildSquad(state.players.entries(), this.room.sessionId, me?.team ?? 0, state.mode as GameMode)),
      players: this.stable("players", Array.from(state.players.entries()).map(([id, p]) => ({
        id, name: p.name, team: p.team, kills: p.kills, deaths: p.deaths, assists: p.assists ?? 0, score: p.score,
        ping: p.ping, bot: p.bot, alive: p.alive, me: id === this.room.sessionId, connected: p.connected,
      })).sort((a, b) => b.score - a.score || b.kills - a.kills)),
    });
  }

  private hudLists = new Map<string, string>();
  /**
   * The previous HUD list when nothing in it changed. State patches arrive 30 times a second,
   * and a fresh array each time would re-render every panel that shows players.
   */
  private stable<K extends "squad" | "players">(key: K, next: ReturnType<typeof hud>[K]): ReturnType<typeof hud>[K] {
    const signature = JSON.stringify(next);
    if (this.hudLists.get(key) === signature) return hud()[key];
    this.hudLists.set(key, signature);
    return next;
  }

  /** The previous grenade-aim object when nothing visible changed (the fuse shows in tenths). */
  private stableAim(aim: ReturnType<LocalPlayer["grenadeAim"]>, airburst: boolean) {
    const prev = hud().grenadeAim, next = aim && { ...aim, airburst };
    const tenths = (fuse: number | null) => fuse === null ? null : Math.ceil(fuse / 100);
    if (prev && next && prev.lob === next.lob && prev.airburst === next.airburst && tenths(prev.fuse) === tenths(next.fuse)) return prev;
    return next;
  }

  traceFrom(origin: V3, dir: V3, range: number, players = true) {
    const wall = this.world ? raycastWorld(this.R, this.world, origin, dir, range) : null;
    const { distance, target, part } = enemyAlongRay(origin, dir, wall?.distance ?? range,
      players ? this.remotes.values() : [], hud().mode === "tdm", hud().myTeam, this.clock.now());
    const point: V3 = [origin[0] + dir[0] * distance, origin[1] + dir[1] * distance, origin[2] + dir[2] * distance];
    return { point, distance, target, part, wall: target ? null : wall };
  }

  onLocalShot(weapon: WeaponId, origin: V3, dirs: V3[], traces = dirs.map((dir) => this.traceFrom(origin, dir, WEAPONS[weapon].range))) {
    const rig = this.local?.thirdPerson && !this.local.throughSight ? this.tpp : this.fpp;
    // The scoped viewmodel is hidden and not animated; its old muzzle is stale.
    const muzzle = this.local?.scoped ? new THREE.Vector3(...origin) : rig?.muzzle ?? new THREE.Vector3(...origin);
    if (!this.local?.scoped) this.effects.muzzleFlash(muzzle, new THREE.Vector3(...dirs[0]), FLASH_SIZE[weapon] ?? 1);
    audio.shot(weapon, undefined, true);
    let struck = 0;
    for (const [i, hit] of traces.entries()) {
      const point = new THREE.Vector3(...hit.point);
      if (this.effects.tracesPellet(i, traces.length)) this.effects.tracer(muzzle, point, "local");
      if (hit.target) {
        // Prediction is visual only. Damage, scores and kill confirmation stay server-owned.
        if (performance.now() - hud().hitmarker.at > 150 || !hud().hitmarker.confirmed) {
          hud().set({ hitmarker: { at: performance.now(), head: hit.part === "head", kill: false, confirmed: false, damage: 0 } });
        }
      } else if (hit.wall) {
        this.effects.impact(point, new THREE.Vector3(...hit.wall.normal), point.y < 0.1);
        // A load of buckshot is heard landing as a couple of strikes, not nine.
        if (struck++ < IMPACT_SOUNDS) audio.impact(point, point.y < 0.1);
      }
    }
  }

  private confirmedBlood(point: V3, dir: V3, head: boolean) {
    const impact = new THREE.Vector3(...point);
    this.effects.blood(impact, new THREE.Vector3(...dir), head);
    if (!this.world) return;
    // Only stain real nearby geometry, offset beyond the hitbox to avoid self-intersection.
    const start: V3 = [point[0] + dir[0] * 0.08, point[1] + dir[1] * 0.08, point[2] + dir[2] * 0.08];
    const surface = raycastWorld(this.R, this.world, start, dir, 3);
    if (surface) this.effects.bloodSplatter(new THREE.Vector3(...surface.point), new THREE.Vector3(...surface.normal), head);
  }

  /** Someone else swung a blade: their swing plays, and it is heard, with the hit if it landed. */
  private remoteSwing(ev: SwingEvent) {
    const remote = this.remotes.get(ev.id);
    if (!remote) return;
    remote.setWeapon(ev.weapon);
    remote.onShot(ev.swing, ev.blow === "heavy");
    const at = remote.posed && remote.rig ? remote.rig.muzzle : remote.pos;
    audio.swing(ev.weapon, at, ev.swing, ev.blow === "heavy");
    if (ev.hit) audio.slash(!!ev.backstab, at);
  }

  private remoteShot(ev: ShotEvent) {
    if (!WEAPONS[ev.weapon]) return;
    const remote = this.remotes.get(ev.id);
    remote?.onShot();
    const friendly = hud().mode === "tdm" && remote?.team === hud().myTeam;
    // A character skipped this frame (off-screen) has a stale muzzle; its eye is close enough.
    const from = remote?.posed && remote.rig ? remote.rig.muzzle : new THREE.Vector3(...ev.origin);
    audio.shot(ev.weapon, from, false, friendly ? "ally" : "enemy");
    audio.cycle(ev.weapon, from);
    if (ev.ends[0]) this.effects.muzzleFlash(from, new THREE.Vector3(...ev.ends[0]).sub(from).normalize(), FLASH_SIZE[ev.weapon] ?? 1, false);
    if (!friendly) this.nearMiss(ev);
    let struck = 0, shown = 0;
    ev.ends.forEach((end, i) => {
      const to = new THREE.Vector3(...end);
      if (this.effects.tracesPellet(i, ev.ends.length)) this.effects.tracer(from, to, friendly ? "friendly" : "enemy");
      if (ev.hits?.[i]) {
        const delta = to.clone().sub(new THREE.Vector3(...ev.origin)).normalize();
        this.confirmedBlood(end, delta.toArray() as V3, ev.hits[i] === "head");
      }
      if (ev.impacts[i] && this.world && this.effects.remoteImpact(to, this.camera.position, shown)) {
        shown++;
        const delta = to.clone().sub(new THREE.Vector3(...ev.origin));
        const distance = delta.length(); delta.normalize();
        const wall = raycastWorld(this.R, this.world, ev.origin, delta.toArray() as V3, distance + 0.1);
        if (wall) {
          const at = new THREE.Vector3(...wall.point);
          this.effects.impact(at, new THREE.Vector3(...wall.normal), to.y < 0.1);
          if (struck++ < IMPACT_SOUNDS && at.distanceTo(this.camera.position) < IMPACT_EARSHOT) audio.impact(at, to.y < 0.1);
        }
      }
    });
  }

  /**
   * An enemy's bullets going past: heard at the nearest point of the closest one's flight, when
   * that is within WHIZ_RANGE of your ear and the shooter isn't right beside you.
   */
  private nearMiss(ev: ShotEvent) {
    const ear = this.camera.position;
    const origin = _whizFrom.set(...ev.origin);
    if (!this.local?.alive || origin.distanceTo(ear) < WHIZ_MIN_SHOOTER) return;
    let best = WHIZ_RANGE;
    for (const end of ev.ends) {
      const along = _whizAlong.set(...end).sub(origin);
      const length = along.length();
      if (length < 1e-3) continue;
      const t = THREE.MathUtils.clamp(_whizTo.copy(ear).sub(origin).dot(along) / (length * length), 0, 1);
      // A bullet that stopped short of you (in a wall, or in you) never went by.
      if (t >= 0.999) continue;
      const at = _whizTo.copy(origin).addScaledVector(along, t);
      const d = at.distanceTo(ear);
      if (d < best) { best = d; _whizAt.copy(at); }
    }
    if (best < WHIZ_RANGE) audio.whiz(_whizAt, 1 - best / WHIZ_RANGE);
  }

  private dashAt = -1e9;
  /** Whether the local player was mid-dash last frame, and where they last stood when not (feet): the start of their ribbon. */
  private dashing = false;
  private dashFrom = new THREE.Vector3();

  /** F: spends a dash. The server takes it off the player; kills or a new life bring more. */
  private tryDash(now: number) {
    if (now - this.dashAt < DASH_LOCK_MS || !this.local) return;
    if (hud().dash < 1) { audio.spotMiss(); return; }
    this.dashAt = now;
    this.local.dash();
    this.send("dash", 1);
    hud().set({ dash: hud().dash - 1, dashAt: now });
    audio.dash();
  }

  /** Z: marks the enemy in the sights for the team. */
  private trySpot(now: number) {
    if (now < this.spotAt || !this.world) return;
    this.spotAt = now + SPOT_COOLDOWN_MS;
    const world = this.world, tdm = hud().mode === "tdm", myTeam = hud().myTeam;
    const targets: SpotTarget[] = [];
    for (const [id, remote] of this.remotes) {
      if (!remote.alive || (tdm && remote.team === myTeam)) continue;
      targets.push({ id, points: [remote.head.toArray() as V3, [remote.pos.x, remote.pos.y + ((remote.flags & F_SLIDE) ? 0.4 : 1), remote.pos.z]] });
    }
    const origin = this.camera.position.toArray() as V3;
    const dir = this.camera.getWorldDirection(new THREE.Vector3()).toArray() as V3;
    const id = pickSpot(origin, dir, targets, (from, to) => lineOfSight(this.R, world, from, to));
    if (id) this.send("spot", id);
    else audio.spotMiss();
  }

  private onSpotted(ev: SpotEvent) {
    const at = performance.now(), mine = ev.by === this.room.sessionId;
    hud().set({ spots: [...hud().spots.filter((spot) => spot.id !== ev.id && spot.until > at), { id: ev.id, at, until: at + ev.ms, mine }] });
    audio.spot(mine);
  }

  /** Keeps each mark on its enemy: where it is on screen this frame, and gone once they are down or it runs out. */
  private updateSpots(now: number) {
    const spots = hud().spots;
    if (!spots.length) { if (liveSpots.size) liveSpots.clear(); return; }
    let stale = false;
    for (const spot of spots) {
      const remote = this.remotes.get(spot.id);
      if (!remote?.alive || now >= spot.until) { stale = true; liveSpots.delete(spot.id); continue; }
      _spot.copy(remote.head); _spot.y += 0.34;
      const distance = _spot.distanceTo(this.camera.position);
      const behind = _spot.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(_spotDir)) <= 0;
      _spot.project(this.camera);
      liveSpots.set(spot.id, { ...screenSpot(_spot.x, _spot.y, behind), distance });
    }
    if (stale) hud().set({ spots: spots.filter((spot) => liveSpots.has(spot.id)) });
  }

  /** Finds where a throw would leave from: where the arm lets go of the grenade, unless that is past a wall. */
  private aimGrenade(local: LocalPlayer) {
    local.handGrenade = null;
    if (!this.world || !local.alive || local.grenadeHold <= 0.05 && local.throwAnim <= 0) return;
    this.grenadeArm.release(_release).applyQuaternion(local.viewQuat).add(local.viewEye);
    _toHand.subVectors(_release, local.eye);
    const reach = _toHand.length();
    const wall = raycastWorld(this.R, this.world, local.eye.toArray() as V3, _toHand.divideScalar(reach).toArray() as V3, reach + GRENADE_RADIUS);
    if (!wall) local.handGrenade = _release.toArray() as V3;
  }

  /** Shows where the grenade in hand would go. Returns whether it would burst in the air. */
  private updateGrenadeArc(local: LocalPlayer, now: number, viewportHeight: number) {
    const aim = local.alive ? local.grenadeAim(now) : null;
    if (!aim || !this.world) { this.arc.hide(); this.aimed = null; return false; }
    const { origin, vel } = local.grenadeThrow();
    // Only the throw decides the flight; a burning fuse just cuts it shorter.
    if (!this.aimed || this.aimed.origin.some((v, i) => Math.abs(v - origin[i]) > 1e-4) || this.aimed.vel.some((v, i) => Math.abs(v - vel[i]) > 1e-3)) {
      this.aimed = { origin, vel, path: grenadeFlight(origin, vel, GRENADE.fuseMs / 1000, nearestSurface(this.world)) };
    }
    return this.arc.show(this.aimed.path, Math.round((aim.fuse ?? GRENADE.fuseMs) / 1000 * GRENADE_STEP_HZ), this.camera, viewportHeight);
  }

  /** Your grenade just left the hand: it's in the world from this frame, before the server answers. */
  grenadeThrown(origin: V3, vel: V3, fuseSeconds: number) {
    if (!this.world) return;
    const { points } = grenadeFlight(origin, vel, fuseSeconds, nearestSurface(this.world));
    this.thrown.predict(points, performance.now(), this.room.sessionId, this.handGrenade);
  }

  /** Which way (degrees clockwise from the view) the closest grenade that can hurt you lies, or null. */
  private grenadeThreat(local: LocalPlayer, now: number) {
    const world = this.world;
    if (!world || !local.alive) return null;
    const players = this.room.state.players, self = this.room.sessionId, eye = local.eye.toArray() as V3;
    const team = this.room.state.mode === "tdm" ? players.get(self)?.team : undefined;
    const at = this.thrown.nearest(eye, GRENADE.radius, now, self,
      (owner) => owner === self || team === undefined || players.get(owner)?.team !== team,
      (g) => lineOfSight(this.R, world, [g[0], g[1] + 0.25, g[2]], eye));
    return at && Math.round(relativeBearing(local.yaw, bearingYaw(at[0] - eye[0], at[2] - eye[2])) * 180 / Math.PI);
  }

  /** The hands round the grenade that is out or being thrown, for the arms' IK. */
  private holdGrenade(local: LocalPlayer, dt: number, now: number): RigState["grenade"] {
    if (local.drawnGrenadeAt) this.pinAt = local.drawnGrenadeAt;
    if (!local.alive || local.emote) return undefined;
    return this.grenadeArm.update(dt, {
      hold: local.grenadeHold, throwing: local.throwAnim, sincePull: (now - this.pinAt) / 1000, lob: local.lob, sway: local.sway, rise: local.bob.y,
    });
  }

  /** The grenade itself, in the right hand of whichever body is shown, until it's thrown. */
  private placeHandGrenade(local: LocalPlayer) {
    const { group, pin, lever } = this.handGrenade;
    const throwing = local.throwAnim;
    const rig = local.thirdPerson && !local.throughSight ? this.tpp : this.fpp;
    const palm = rig?.object.visible ? rig.inst?.bones.get("hand_r") : undefined;
    group.visible = !!palm && local.alive && !local.emote && (throwing > 0 ? 1 - throwing < THROW_RELEASE : local.grenadeHold > 0.05);
    if (!group.visible || !palm) return;
    palm.updateMatrixWorld(true);
    // The pin stays in until the left hand pulls it out and drops it; only the close view shows that.
    this.grenadeArm.place(group, pin, palm, rig === this.fpp ? rig?.inst?.bones.get("hand_l") : undefined);
    // The lever flies off on the throw.
    lever.visible = throwing === 0;
  }

  private onKill(ev: KillEvent) {
    const players = this.room.state.players;
    const killer = players.get(ev.killer), victim = players.get(ev.victim);
    const at = performance.now();
    const self = ev.killer === ev.victim;
    const name = self ? ev.weapon === "fall" ? "Fall damage" : "Own grenade" : ev.killerInfo?.name ?? killer?.name ?? "Unknown player";
    hud().set({ killfeed: [...hud().killfeed.filter((k) => at - k.at < 7000), {
      key: ++this.killSeq, killer: name, killerTeam: ev.killerInfo?.team ?? killer?.team ?? 0,
      victim: ev.victimInfo?.name ?? victim?.name ?? "Player", victimTeam: ev.victimInfo?.team ?? victim?.team ?? 0, weapon: ev.weapon,
      headshot: ev.headshot, mine: ev.killer === this.room.sessionId || ev.victim === this.room.sessionId, at,
      localKill: !self && ev.killer === this.room.sessionId, localDeath: ev.victim === this.room.sessionId,
    }].slice(-5) });
    if (ev.victim === this.room.sessionId) {
      this.local?.die(); this.killer = self ? "" : ev.killer;
      const position = !self ? ev.killerInfo?.position ?? (killer ? [killer.x, killer.y, killer.z] as V3 : null) : null;
      this.deathCamera.start(this.local?.eye ?? new THREE.Vector3(), position ? new THREE.Vector3(...position).add(new THREE.Vector3(0, 1.5, 0)) : null);
      hud().set({ alive: false, hp: 0, regenerating: false, respawnAt: ev.respawnAt ?? this.clock.now() + RESPAWN_MS, killedBy: {
        id: this.killer, name, weapon: ev.weapon, headshot: ev.headshot,
        hp: self ? null : ev.killerInfo?.hp ?? killer?.hp ?? null,
        distance: ev.distance ?? (position && this.local ? this.local.eye.distanceTo(new THREE.Vector3(...position).add(new THREE.Vector3(0, 1.5, 0))) : null),
        streak: ev.streak, at,
      } });
    } else if (ev.killer === this.room.sessionId) {
      audio.elimination(ev.headshot);
      this.local?.onKillScavenge();
      const previous = hud().elimination;
      hud().set({ elimination: { name: ev.victimInfo?.name ?? victim?.name ?? "Player", weapon: ev.weapon,
        headshot: ev.headshot, streak: ev.streak, at, count: previous && at - previous.at < 2800 ? previous.count + 1 : 1 } });
    }
  }

  update(dt: number, viewportHeight: number, pixelRatio = 1) {
    if (this.disposed || !this.local) return;
    this.averageFrameTime += (Math.min(dt, 0.25) - this.averageFrameTime) * (1 - Math.exp(-dt * 2));
    const worst = this.worstFrame;
    worst.current = Math.max(worst.current, dt);
    worst.elapsed += dt;
    if (worst.elapsed >= 1) { worst.last = worst.current; worst.current = worst.elapsed = 0; }
    dt = Math.min(dt, 0.1);
    const now = performance.now(), local = this.local;
    const portrait = this.input.touch && window.innerHeight > window.innerWidth;
    if (hud().mobilePortrait !== portrait) hud().set({ mobilePortrait: portrait });
    if (this.input.consume("KeyB")) this.openLoadout();
    if (this.input.consume("KeyH")) hud().set({ help: !hud().help });
    const active = hud().conn === "connected" && !portrait && !hud().menu && !hud().loadoutOpen && !hud().customizingControls && !this.matchEnded && (this.input.locked || this.input.touch);
    this.input.enabled = active;
    if (!active) { this.input.releaseAll(); local.cancelActions(); }
    const scoreboard = this.input.held("Tab");
    local.thirdPerson = useSettings.getState().thirdPerson;
    const renderTime = this.clock.now() - INTERP_DELAY_MS;
    const enemyReadability = this.input.touch ? "touch" : useSettings.getState().quality === "low";
    for (const remote of this.remotes.values()) {
      remote.setReadability((hud().mode !== "tdm" || remote.team !== hud().myTeam) && enemyReadability);
      remote.update(dt, renderTime, this.camera.position);
      remote.updateTag(this.scene, hud().mode === "tdm" && remote.team === hud().myTeam);
      // The ribbon is drawn at any distance: it is how you tell where a dashing player went.
      if (remote.dashing || remote.dashEnded) this.effects.dashRibbon(remote.id, remote.pos, remote.dashFrom);
      if (remote.dashing && remote.pos.distanceToSquared(this.camera.position) < WAKE_RANGE * WAKE_RANGE) this.effects.dashTrail(remote.pos, remote.vel, dt);
    }
    // Read before the local player's update, which clears the frame's presses.
    const spotPressed = this.input.consume("KeyZ");
    if (this.input.consume("KeyF") && active && local.alive) this.tryDash(now);
    local.update(dt, this.input, now);
    // In third person the player sees their own wake, thinner than everyone else sees it.
    const dashing = local.alive && local.ms.dashTime > 0;
    _dashPosition.set(local.ms.x, local.ms.y, local.ms.z);
    if (local.thirdPerson && (dashing || this.dashing)) this.effects.dashRibbon(this.room.sessionId, _dashPosition, this.dashFrom, OWN_RIBBON);
    if (local.thirdPerson && dashing) this.effects.dashTrail(_dashPosition, _dashVelocity.set(local.ms.vx, 0, local.ms.vz), dt, false);
    if (!dashing) this.dashFrom.copy(_dashPosition);
    this.dashing = dashing;
    local.updateView();
    if (local.alive) local.camera(this.camera, dt);
    else {
      const remote = this.remotes.get(this.killer);
      const deathCam = this.deathCamera.update(this.camera, dt, local.eye, local.yaw,
        remote?.alive && remote.rig && this.room.state.players.get(this.killer)?.connected ? remote.head : null,
        (origin, direction, distance) => this.world ? raycastWorld(this.R, this.world, origin.toArray() as V3, direction.toArray() as V3, distance)?.distance ?? null : null);
      if (hud().deathCam !== deathCam) hud().set({ deathCam });
    }
    if (this.shake > 0) {
      const k = this.shake * this.shake * 0.04;
      this.camera.rotateX((Math.random() - 0.5) * k);
      this.camera.rotateY((Math.random() - 0.5) * k);
      this.shake = Math.max(0, this.shake - dt * 2.2);
    }
    this.aimGrenade(local);
    const airburst = this.updateGrenadeArc(local, now, viewportHeight);
    liveView.x = local.motion.position.x; liveView.z = local.motion.position.z; liveView.yaw = local.yaw; liveView.alive = local.alive;
    const fov = local.alive ? local.currentFov() : 62;
    if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    if (active && local.alive && spotPressed) this.trySpot(now);
    // Characters are skinned with culling off (their bounds don't follow the animation), so cull
    // them here, against this frame's camera, with a sphere covering a gun, a peek or an emote.
    // Off-screen ones are neither animated nor drawn unless they may cast a shadow into view.
    this.camera.updateMatrixWorld();
    _frustum.setFromProjectionMatrix(_viewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    const preset = PRESETS[useSettings.getState().quality];
    const bladeTrail = useSettings.getState().quality !== "low";
    const shadowReach = preset.shadows ? preset.shadowExtent + 4 : 0;
    for (const remote of this.remotes.values()) {
      _bounds.center.set(remote.pos.x, remote.pos.y + 1, remote.pos.z);
      remote.animate(dt, _frustum.intersectsSphere(_bounds) || remote.pos.distanceTo(this.camera.position) < shadowReach, bladeTrail);
    }
    this.shownTime = renderTime;
    this.updateSpots(now);
    if (local.alive && local.ads > 0.4) updateSightMotion(dt, {
      swayX: local.sway.x, swayY: local.sway.y, bobX: local.bob.x, bobY: local.bob.y,
      strafe: local.ms.vx * Math.cos(local.yaw) - local.ms.vz * Math.sin(local.yaw), vy: local.ms.vy,
      recoil: local.recoil, time: now / 1000,
    });
    const s: RigState = {
      x: local.motion.position.x, y: local.motion.position.y, z: local.motion.position.z, yaw: local.yaw, pitch: local.pitch,
      eye: local.viewEye, view: local.viewQuat, fov, speed: Math.hypot(local.ms.vx, local.ms.vz),
      moveYaw: Math.atan2(-local.ms.vx, -local.ms.vz), crouch: local.crouchT > 0.5, slide: local.slideT,
      grounded: local.ms.grounded, alive: local.alive, sprint: local.ms.sprinting ? 1 : 0,
      ads: local.ads, quickScope: local.quickScope, optic: local.optic, reload: local.reloadProgress,
      bob: local.bob, sway: local.sway, stride: local.stride, tuck: local.tuck, throwing: Math.max(local.throwAnim, local.grenadeHold), lean: local.lean,
      sinceShot: local.sinceShot(now), sinceDraw: local.sinceDraw(now), emote: local.emote,
      swing: local.swings, trick: local.trick, heavy: local.heavy, bladeTrail, sinceInspect: local.sinceInspect(now),
      grenade: this.holdGrenade(local, dt, now),
    };
    if (local.emote) s.yaw = local.emoteYaw;
    this.fpp?.setWeapon(local.weapon); this.tpp?.setWeapon(local.weapon);
    // Emoting pulls the camera out so you can see yourself.
    // A red dot in third person is aimed through the sight with the first-person arms.
    this.fpp?.setVisible(local.alive && (!local.thirdPerson || local.throughSight) && !local.emote && !local.scoped);
    this.tpp?.setVisible(((local.thirdPerson || !!local.emote) && !local.throughSight) || !local.alive);
    if (this.fpp?.object.visible) this.fpp.update(dt, s);
    if (this.tpp?.object.visible) this.tpp.update(dt, s);
    const shown = this.fpp?.object.visible ? this.fpp : this.tpp?.object.visible ? this.tpp : null;
    const ejection = EJECTION[local.weapon];
    if (shown?.ejected && ejection && local.alive) {
      shown.gunToWorld(ejection.port, _ejectAt, _ejectTurn);
      this.effects.casing(_ejectAt, _ejectTurn, _ejectCarry.set(local.ms.vx, local.ms.vy, local.ms.vz), ejection, local.motion.position.y);
    }
    this.placeHandGrenade(local);
    this.thrown.update(dt, now, this.room.state.grenades, this.room.sessionId);
    this.effects.setQuality(useSettings.getState().quality);
    this.effects.setViewportHeight(viewportHeight * pixelRatio);
    this.effects.update(dt, this.camera.position);
    audio.setVolume(useSettings.getState().volume);
    audio.setListener(this.camera.position, this.camera.getWorldDirection(new THREE.Vector3()));
    if (now >= this.pingAt) { this.send("ping", { c: now, rtt: this.clock.rtt }); this.pingAt = now + 1500; }
    if (now >= this.hudAt) {
      this.hudAt = now + 50;
      const ammo = local.ammo[local.weapon];
      const mapPlayers: MapPlayer[] = [];
      if (hud().conn === "connected") {
        const me = this.room.state.players.get(this.room.sessionId);
        if (local.alive) mapPlayers.push({
          id: this.room.sessionId, name: me?.name ?? "You", x: local.motion.position.x,
          y: local.motion.position.y, z: local.motion.position.z, yaw: local.yaw, relation: "self", slot: 0,
        });
        const squad = hud().squad;
        for (const [id, remote] of this.remotes) {
          const player = this.room.state.players.get(id);
          if (!remote.alive || !player?.alive || !player.connected) continue;
          const relation = mapRelation(id, player.team, this.room.sessionId, me?.team ?? hud().myTeam, this.room.state.mode as GameMode);
          // Like PUBG, enemies never appear on the map; only hit directions reveal them.
          if (relation === "enemy") continue;
          mapPlayers.push({ id, name: remote.name, x: remote.pos.x, y: remote.pos.y, z: remote.pos.z, yaw: remote.yaw,
            relation, slot: squad.find((member) => member.id === id)?.slot });
        }
      }
      let enemyInSight = false;
      if (active && local.alive) {
        const origin = this.camera.position.toArray() as V3;
        const direction = this.camera.getWorldDirection(new THREE.Vector3()).toArray() as V3;
        const sight = this.traceFrom(origin, direction, local.def.range);
        enemyInSight = !!sight.target;
        if (enemyInSight && local.thirdPerson && !local.throughSight) {
          // A shoulder camera can see around cover that still blocks the actual shot.
          const shotDir = new THREE.Vector3(...sight.point).sub(local.eye).normalize().toArray() as V3;
          enemyInSight = this.traceFrom(local.eye.toArray() as V3, shotDir, local.def.range).target === sight.target;
        }
      }
      hud().set({
        alive: local.alive, weapon: local.weapon, primary: local.primary, melee: local.melee, mag: ammo.mag, reserve: ammo.reserve,
        grenades: local.grenades, grenadeAim: this.stableAim(local.grenadeAim(now), airburst), grenadeThreat: this.grenadeThreat(local, now), reloading: local.reloadBar, ads: local.ads, scoped: local.scoped,
        thirdPerson: local.thirdPerson, spreadDeg: local.spread, enemyInSight,
        crosshairRadius: Math.min(120, Math.max(3, spreadRadius(local.spread, fov, viewportHeight))),
        cameraFov: fov, locked: this.input.locked, scoreboard, fps: Math.round(1 / Math.max(this.averageFrameTime, 0.001)),
        fpsLow: Math.round(1 / Math.max(this.worstFrame.last, 0.001)),
        ping: Math.round(this.clock.rtt), serverOffset: this.clock.offset,
        killerMarker: local.alive ? null : this.deathCamera.marker(this.camera),
        mapPlayers, peek: local.leanSide, emoteMenu: local.emoteMenu && local.alive, emote: local.emote,
        threats: hud().threats.some((threat) => now - threat.at >= THREAT_MS) ? hud().threats.filter((threat) => now - threat.at < THREAT_MS) : hud().threats,
      });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const clean of this.cleanup) clean();
    this.input.detach(); this.local?.dispose(); this.world?.free(); this.world = null;
    this.fpp?.dispose(); this.tpp?.dispose();
    for (const remote of this.remotes.values()) remote.dispose();
    this.thrown.dispose();
    this.arc.dispose();
    this.handGrenade.group.removeFromParent();
    this.handGrenade.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Points) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    });
    this.effects.dispose(); audio.dispose();
  }
}
