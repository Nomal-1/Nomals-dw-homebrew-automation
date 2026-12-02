import { MODULE_ID, SETTINGS } from "../constants.js";

// GM-only quality-of-life for the Simple Fog module (optional dependency).
//
// Simple Fog always draws its fog over the map for the GM at a fixed opacity,
// which makes battlemaps look dark while running a scene. With this feature on,
// the GM sees the fog only while the Simple Fog layer is the active layer (i.e.
// while painting or erasing fog); on every other layer the fog layer is fully
// transparent for the GM. Players are never affected: the code returns early
// for non-GM users, so their fog keeps hiding the map as before.
//
// We only touch the fog layer's container alpha (a PIXI display property) and
// never Simple Fog's own data or settings, so turning this off (or removing the
// module) restores Simple Fog's normal behaviour immediately.

const PATCH_FLAG = "_nomalsGmFogToggle";

function isEnabled() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.GM_HIDE_FOG_OUTSIDE_LAYER);
  } catch {
    return false;
  }
}

function applyFogAlpha(layer = canvas?.simplefog) {
  if (!layer || !game.user?.isGM) return;
  layer.alpha = !isEnabled() || layer.active ? 1 : 0;
}

function patchLayerClass(layer) {
  const proto = Object.getPrototypeOf(layer);
  if (!proto || proto[PATCH_FLAG]) return;

  const originalActivate = proto._activate;
  const originalDeactivate = proto._deactivate;
  if (typeof originalActivate !== "function" || typeof originalDeactivate !== "function") {
    console.warn(`${MODULE_ID} | Simple Fog layer has no _activate/_deactivate; GM fog toggle disabled.`);
    return;
  }

  proto._activate = function (...args) {
    const result = originalActivate.apply(this, args);
    applyFogAlpha(this);
    return result;
  };
  proto._deactivate = function (...args) {
    const result = originalDeactivate.apply(this, args);
    applyFogAlpha(this);
    return result;
  };
  proto[PATCH_FLAG] = true;
}

export function refreshGmFogVisibility() {
  applyFogAlpha();
}

export function registerGmFogVisibility() {
  Hooks.on("canvasReady", () => {
    if (!game.user?.isGM) return;
    if (!game.modules.get("simplefog")?.active) return;
    const layer = canvas.simplefog;
    if (!layer) return;
    patchLayerClass(layer);
    applyFogAlpha(layer);
  });
}
