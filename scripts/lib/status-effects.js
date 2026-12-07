// 스턴엣지 계열이 거는 "마비" 상태를 Foundry 상태 이펙트로 표현한다(고정
// 수치 효과가 없는, 서사적 판단용 상태 — ARCHITECTURE.md 원문 참고). GM이
// "기본 상태 아이콘은 너무 밋밋하다"고 해서, CONFIG.statusEffects에 이
// 모듈 전용 항목을 하나 등록해 최소한 전용 아이콘(icons/svg/paralysis.svg)이
// 확실히 뜨게 하고, Sequencer + JB2A가 깔려 있으면(둘 다 없어도 정상 동작 —
// 있으면 덤으로) 발동/해제 순간 번쩍이는 연출을 한 번 얹는다.
//
// 더 화려한 상태 아이콘 자체를 원하면 GM이 별도로 "DFreds Status Effects"
// 같은 상태 이펙트 관리 모듈을 설치해서 이 statusId(아래 STATUS_ID)에 맞는
// 아이콘을 덮어쓰는 방법도 있다 — 이 모듈이 직접 그런 모듈에 의존하지는
// 않는다(설치 여부와 무관하게 항상 동작해야 하므로).
//
// 추가로 Token Magic FX가 깔려 있으면 마비 상태인 토큰에 노란색으로 오가는
// 발광(glow) 필터를 직접 걸어준다(공통 로직은 lib/token-magic-fx.js 참고).
import { applyGlowFilter, clearGlowFilter, getSceneTokensFor } from "./token-magic-fx.js";

const STATUS_ID = "nomalsDwHomebrewParalysis";
const TOKEN_MAGIC_FILTER_ID = "nomalsDwHomebrewParalysis";

export function registerParalysisStatusEffect() {
  const effect = {
    id: STATUS_ID,
    name: "NOMALS_DW_HOMEBREW.GuiltyGear.ParalysisStatusName",
    img: "icons/svg/paralysis.svg"
  };

  // V14부터 CONFIG.statusEffects가 배열에서 {[id]: 설정} 객체로 바뀌었다
  // (V12/V13은 배열). 둘 다 지원한다.
  const registry = CONFIG.statusEffects;
  if (Array.isArray(registry)) {
    if (!registry.some((e) => e.id === STATUS_ID)) registry.push(effect);
    return;
  }

  if (registry && !(STATUS_ID in registry)) registry[STATUS_ID] = effect;
}

// Sequencer/JB2A가 없어도(대부분의 세계에 없음) 조용히 건너뛴다 — 있을 때만
// 번개가 대상을 스치는 연출을 한 번 재생한다. 실패해도 상태 적용 자체는
// 이미 끝난 뒤라 게임 진행에 영향이 없도록 별도로 감싸서 처리한다.
async function maybePlayFlourish(actor) {
  if (typeof Sequencer === "undefined") return;
  if (!game.modules.get("jb2a_patreon")?.active && !game.modules.get("JB2A_DnD5e")?.active) return;

  const tokens = getSceneTokensFor(actor);
  if (tokens.length === 0) return;

  try {
    const file = "jb2a.static_electricity.03.blue";
    for (const token of tokens) {
      new Sequence().effect().file(file).attachTo(token).scaleToObject(2).fadeOut(500).play();
    }
  } catch (err) {
    console.warn("nomals-dw-homebrew-automation | status-effects: Sequencer flourish failed", err);
  }
}

function applyTokenMagicParalysis(actor) {
  return applyGlowFilter(actor, TOKEN_MAGIC_FILTER_ID, {
    color1: 0xfff066,
    color2: 0xffffff,
    outerStrength: 4,
    innerStrength: 1,
    loopDuration: 1500
  });
}

function clearTokenMagicParalysis(actor) {
  return clearGlowFilter(actor, TOKEN_MAGIC_FILTER_ID);
}

export function isParalyzed(actor) {
  return Boolean(actor.statuses?.has(STATUS_ID));
}

export async function applyParalysis(actor) {
  if (isParalyzed(actor)) return;
  await actor.toggleStatusEffect(STATUS_ID, { active: true });
  await maybePlayFlourish(actor);
}

export async function clearParalysis(actor) {
  if (!isParalyzed(actor)) return;
  await actor.toggleStatusEffect(STATUS_ID, { active: false });
}

// GM이 토큰 HUD에서 마비 아이콘을 직접 눌러서 끄는 등, 이 모듈의 clearParalysis()를
// 거치지 않는 경로로 상태가 지워질(또는 걸릴) 수도 있다. 그래서 Token Magic FX
// 필터의 적용/해제는 createActiveEffect/deleteActiveEffect 훅에서 한 곳으로
// 통일해 처리한다 - HUD로 껐든 이 모듈이 코드로 껐든 항상 발광도 같이 사라진다.
function isParalysisEffect(effect) {
  return Boolean(effect.statuses?.has(STATUS_ID));
}

// 효과를 만들거나 지운 사람의 화면에서만 필터를 건다. 모든 클라이언트에서
// 돌리면 그 토큰을 고칠 권한이 없는 플레이어 쪽에서 권한 오류가 난다.
export function registerParalysisTokenMagicSync() {
  Hooks.on("createActiveEffect", (effect, _options, userId) => {
    if (userId !== game.user.id) return;
    if (!isParalysisEffect(effect)) return;
    const actor = effect.parent;
    if (actor instanceof Actor) applyTokenMagicParalysis(actor);
  });

  Hooks.on("deleteActiveEffect", (effect, _options, userId) => {
    if (userId !== game.user.id) return;
    if (!isParalysisEffect(effect)) return;
    const actor = effect.parent;
    if (actor instanceof Actor) clearTokenMagicParalysis(actor);
  });
}
