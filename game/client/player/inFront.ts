import * as THREE from "three";

/** The nearest slice of the depth buffer, kept for what the player holds. */
const NEAREST = 0.12;

/**
 * Draws an object ahead of the world whatever is closer, as shooters draw the arms: standing against
 * a wall, the gun is not cut off by it. Its own parts still hide each other as they should. It costs
 * nothing: the same draws, into the front of the depth range. `when` turns it off (seen from outside).
 */
export function drawInFront(object: THREE.Object3D, when?: () => boolean) {
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.inFront) return;
    mesh.userData.inFront = true;
    mesh.onBeforeRender = (renderer) => { if (!when || when()) renderer.getContext().depthRange(0, NEAREST); };
    mesh.onAfterRender = (renderer) => { renderer.getContext().depthRange(0, 1); };
  });
}
