import { MODULE_ID } from "../constants.js";
import { promptActorTarget, announceActionApplied } from "./dw-api.js";
import { applyParalysis } from "./status-effects.js";

// 스턴엣지·다이어 에클라 등으로 "마비를 걸 대상"을 고르는 일.
//
// 플레이어는 괴물 토큰에 관찰 권한이 없어서 대상 목록에 괴물이 하나도 안 나오고
// (숨긴 토큰이면 더더욱), 자기 것이 아닌 액터에는 상태를 걸 수도 없다. 그래서
// 세션 1에서 스턴엣지의 대상 목록에 카이 자신만 떴다. 이제는 GM이 아닌 사람이
// 쓰면 GM에게 Foundry 질의(user.query)로 넘겨서, GM 화면에서 대상을 고르고
// GM 권한으로 마비를 건다. GM 자신이 쓰면 그 자리에서 바로 고른다.

const QUERY_NAME = `${MODULE_ID}.paralysisTarget`;

async function pickAndApply(actor, moveName) {
  const target = await promptActorTarget(actor, {
    title: game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisTargetTitle", { name: actor.name, move: moveName }),
    label: game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisTargetLabel"),
    excludeSelf: true
  });
  if (!target) return null;

  await applyParalysis(target);
  announceActionApplied(actor, moveName, game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisApplied", { target: target.name }));
  return target;
}

// GM 쪽 처리 함수. 돌려주는 값은 질의로 보낼 수 있게 단순한 객체로.
async function handleParalysisQuery({ actorUuid, moveName } = {}) {
  const actor = actorUuid ? await fromUuid(actorUuid) : null;
  if (!actor) return null;
  const target = await pickAndApply(actor, moveName);
  return target ? { uuid: target.uuid, name: target.name } : null;
}

export function registerParalysisTargetQuery() {
  CONFIG.queries ??= {};
  CONFIG.queries[QUERY_NAME] = handleParalysisQuery;
}

// 대상을 골라 마비를 건다. 고른 대상(액터) 또는 취소·실패면 null.
export async function chooseParalysisTarget(actor, moveName) {
  // Foundry 12에는 질의(user.query)가 없다 — 그때는 예전처럼 이 자리에서 고른다.
  if (game.user.isGM || typeof User.prototype.query !== "function") return pickAndApply(actor, moveName);

  const gm = game.users.activeGM;
  if (!gm) {
    ui.notifications.warn(game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisNoGm"));
    return null;
  }

  ui.notifications.info(game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisAskingGm"));
  try {
    const result = await gm.query(QUERY_NAME, { actorUuid: actor.uuid, moveName }, { timeout: 5 * 60 * 1000 });
    if (!result?.uuid) return null;
    return (await fromUuid(result.uuid)) ?? { name: result.name, uuid: result.uuid };
  } catch (err) {
    console.warn("nomals-dw-homebrew-automation | paralysis query failed", err);
    ui.notifications.warn(game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisQueryFailed"));
    return null;
  }
}
