// The nearest points (or the overlap) of two shapes, only while both still exist in the engine.
// Asking the engine about a shape it has already removed does not fail politely: it hits an
// internal "unreachable" and the engine is stuck for good (every later call fails with "recursive
// use of an object"). Pieces can lose shapes between steps: a solid piece that freezes out of
// liquid metal rebuilds its boxes as it grows, and the engine's list of touching pairs still names
// the old ones until its next step. Brass foundry stopped 5 s in that way (2026-12-09, 0.23.0).
import type RAPIER_NS from '@dimforge/rapier3d-compat';

let skipped = 0, told = 0;

/** true if the engine still has this shape (a check the engine itself answers safely) */
export const alive = (c: RAPIER_NS.Collider | null | undefined): c is RAPIER_NS.Collider => !!c && c.isValid();

export function safeContact(a: RAPIER_NS.Collider, b: RAPIER_NS.Collider, prediction: number): RAPIER_NS.ShapeContact | null {
  if (!alive(a) || !alive(b)) {
    skipped++;
    if (told < 3) {
      told++;
      console.info(`[contact] skipped a contact with a shape the engine had already removed (${skipped} so far): no engine crash`);
    }
    return null;
  }
  return a.contactCollider(b, prediction);
}
