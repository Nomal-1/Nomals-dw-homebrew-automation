// 님노르의 마법 총 "앱솔랩스 튜너"(초기형) / "아케인셰이드 튜너"(완성형).
// 설계 원문: 티알위키 님노르 문서 3.2와 마스터 구상노트 '님노르 커스텀
// 마법물품 "마법 총"'(2026-12-04 확정 사항 포함).
//
// - 튜너 액션(move 아이템)을 가진 캐릭터가 "주문 시전"으로 마탄을 쓰면,
//   10+에 잔류 마력 카운트 +3, 7~9에 +1이 쌓인다. 마탄 주문 자체는 튜너와
//   독립된 기본 주문이고, 튜너는 카운트만 받아 둔다.
// - 튜너 액션을 클릭하면 "방출"이다: 카운트 2/4/6을 고르고 곧바로 주문
//   시전(마탄)으로 이어진다. 카운트는 판정 결과와 무관하게 소모되고, 7+이면
//   마탄 피해에 +1d4/+2d4/+3d4가 붙는다. 방출한 시전에는 카운트가 쌓이지
//   않는다. 6-이면 과열도 쌓이지 않는다.
// - 과열: 방출이 성공(7+)하면 추가 주사위 수만큼 쌓인다. 과열 1당 마탄 시전
//   판정 -1, 마탄을 시전할 때마다 판정 후 1씩 줄어든다.
// - 파워업(처음엔 꺼져 있고 GM이 튜너 액션의 배지로 켠다):
//   관통 — 약점을 파악한 마법적 존재에게 방출하면 그 피해가 방어를 무시.
//   ([분석]은 튜너와 별개의 독립 액션으로 따로 만든다.)
//
// 주문 시전 흐름(판정 전 주문 고르기, 피해 굴림)은 dw-automation의 Cast a
// Spell 자동화가 담당하고, 이 파일은 그 공개 연결 지점(registerSpellCastHandler)
// 으로만 끼어든다: 방출 중엔 마탄만 고르게 하고, 마탄이면 과열만큼 판정을
// 깎고, 결과가 나오면 카운트·과열을 계산한다. 방출 추가 피해는 다음 주문
// 피해 굴림에 한 번 더하는 대기 보너스(setPendingSpellEffectBonus)로 넘긴다.
import { MODULE_ID, DW_AUTOMATION_MODULE_ID } from "../constants.js";
import { announceActionApplied, getOrCreateTagsContainer, isMoveItemDisabled } from "../lib/dw-api.js";

export const TUNER_NAMES = ["앱솔랩스 튜너", "아케인셰이드 튜너"];
const TUNER_FLAG = "arcaneTuner"; // 아이템 플래그: true면 이름과 무관하게 튜너로 본다
const POWERUP_PIERCING = "tunerPiercing";

const COUNT_FLAG = "tunerCount";
const HEAT_FLAG = "tunerHeat";

const CONTEXT_TTL_MS = 3 * 60 * 1000;
const DISCHARGE_OPTIONS = [2, 4, 6];
const SPELL_BONUS_FLAG = "pendingSpellEffectBonus"; // dw-automation의 lib/spell-effect-bonus-state.js
const SPELL_BONUS_SOURCE = "앱솔랩스 튜너 방출";

const MAGIC_MISSILE_NAMES = ["마탄", "Magic Missile"];
const DEFAULT_CAST_NAMES = ["주문 시전", "Cast A Spell", "Cast a Spell"];

// ---- 이름 판별 ----

function dwAutomationList(settingKey, fallback) {
  let raw = "";
  try {
    raw = game.settings.get(DW_AUTOMATION_MODULE_ID, settingKey) ?? "";
  } catch (err) {
    raw = "";
  }
  const names = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...names, ...fallback])];
}

function nameMatches(item, names) {
  const original = item?.flags?.babele?.originalName;
  return names.includes(item?.name) || (original != null && names.includes(original));
}

function castNames() {
  return dwAutomationList("castSpellMoveNames", DEFAULT_CAST_NAMES);
}

function isMagicMissile(spell) {
  if (!spell) return false;
  if (nameMatches(spell, MAGIC_MISSILE_NAMES)) return true;
  // 시트 이름이 "마탄 (형성)"처럼 괄호 부연을 달고 있는 경우
  const base = String(spell.name ?? "").replace(/\s*\(.*\)\s*$/, "").trim();
  return MAGIC_MISSILE_NAMES.includes(base);
}

export function isTunerItem(item) {
  if (!item || item.type !== "move") return false;
  if (item.getFlag?.(MODULE_ID, TUNER_FLAG)) return true;
  return TUNER_NAMES.includes(item.name);
}

export function getTunerItem(actor) {
  if (!actor) return null;
  return actor.items.find((i) => isTunerItem(i) && !isMoveItemDisabled(i)) ?? null;
}

function findCastMove(actor) {
  const names = castNames();
  return actor.items.find((i) => i.type === "move" && nameMatches(i, names)) ?? null;
}

// ---- 상태 ----

export function getCount(actor) {
  return Number(actor.getFlag(MODULE_ID, COUNT_FLAG)) || 0;
}

export function getHeat(actor) {
  return Number(actor.getFlag(MODULE_ID, HEAT_FLAG)) || 0;
}

async function setState(actor, { count, heat }) {
  const changes = {};
  if (count !== undefined) changes[`flags.${MODULE_ID}.${COUNT_FLAG}`] = Math.max(0, Math.floor(count));
  if (heat !== undefined) changes[`flags.${MODULE_ID}.${HEAT_FLAG}`] = Math.max(0, Math.floor(heat));
  if (Object.keys(changes).length) await actor.update(changes);
}

// 방출 선택(튜너 클릭 → 주문 시전 판정)과 이번 마탄 시전의 처리 상태를
// 굴린 사람 클라이언트의 메모리에 둔다. 판정·결과·피해 카드가 전부 같은
// 클라이언트에서 이어지므로 액터 데이터에 쓸 필요가 없다.
const contexts = new Map(); // actorId → { discharge, piercing, result, at, piercingApplied }

function getContext(actor) {
  const ctx = contexts.get(actor.id);
  if (!ctx) return null;
  if (Date.now() - ctx.at > CONTEXT_TTL_MS) {
    contexts.delete(actor.id);
    return null;
  }
  return ctx;
}

function setContext(actor, ctx) {
  contexts.set(actor.id, { discharge: 0, piercing: false, result: null, piercingApplied: false, ...ctx, at: Date.now() });
}

function clearContext(actor) {
  contexts.delete(actor.id);
}

function powerUp(tuner, key) {
  return !!tuner?.getFlag(MODULE_ID, key);
}

// 방출 추가 피해를 dw-automation의 "다음 주문 피해에 한 번 더하기" 대기
// 보너스로 넘긴다. 공개 API에 setter가 있으면 그걸 쓰고, 없으면(옛 버전)
// 같은 플래그를 직접 얹는다.
async function setSpellDamageBonus(actor, formula) {
  const fn = game.modules.get(DW_AUTOMATION_MODULE_ID)?.api?.setPendingSpellEffectBonus;
  if (typeof fn === "function") return fn(actor, formula, SPELL_BONUS_SOURCE);
  return actor.setFlag(DW_AUTOMATION_MODULE_ID, SPELL_BONUS_FLAG, { amount: formula, source: SPELL_BONUS_SOURCE });
}

// ---- 대화상자 ----

async function promptDischarge(actor, tuner) {
  const count = getCount(actor);
  const heat = getHeat(actor);
  const piercing = powerUp(tuner, POWERUP_PIERCING);
  const buttons = DISCHARGE_OPTIONS.map((n) => ({
    action: `d${n}`,
    label: `${n} 소모 · +${n / 2}d4${n >= 4 ? " (일직선 관통)" : ""}`,
    disabled: count < n
  }));
  buttons.push({ action: "cancel", label: "취소" });

  const piercingRow = piercing
    ? `<div class="form-group"><label><input type="checkbox" name="piercing"> 약점을 파악한 마법적 존재에게 쏜다 (방어 무시)</label></div>`
    : "";

  let usePiercing = false;
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: `${tuner.name} — 방출` },
    content: `
      <p>잔류 마력 <b>${count}</b> · 과열 <b>${heat}</b>${heat > 0 ? ` (이번 마탄 판정 -${heat})` : ""}</p>
      <p>방출할 만큼 고르면 곧바로 주문 시전(마탄)으로 이어집니다. 카운트는 결과와 무관하게 소모되고, 6-이면 과열은 쌓이지 않습니다.</p>
      ${piercingRow}
    `,
    buttons: buttons.map((b) => ({
      ...b,
      callback: (event, button) => {
        usePiercing = !!button.form?.elements?.piercing?.checked;
        return b.action;
      }
    })),
    rejectClose: false
  });

  if (!result || result === "cancel") return null;
  return { n: Number(String(result).slice(1)), piercing: usePiercing };
}

async function promptEditState(actor) {
  const count = getCount(actor);
  const heat = getHeat(actor);
  const result = await foundry.applications.api.DialogV2.prompt({
    window: { title: "잔류 마력 · 과열 조정" },
    content: `
      <div class="form-group"><label>잔류 마력</label><input type="number" name="count" value="${count}" min="0"></div>
      <div class="form-group"><label>과열</label><input type="number" name="heat" value="${heat}" min="0"></div>
    `,
    ok: {
      label: "적용",
      callback: (event, button) => ({
        count: Number(button.form.elements.count.value),
        heat: Number(button.form.elements.heat.value)
      })
    },
    rejectClose: false
  });
  if (result) await setState(actor, result);
}

// ---- 튜너 액션 클릭 = 방출 (guilty-gear-attacks.js의 단일 wrapper에서 호출) ----

// 처리했으면 { handled: true, value }를, 아니면 { handled: false }를 돌려준다.
export async function handleTunerRoll(item, wrapped, args) {
  if (game.system.id !== "dungeonworld") return { handled: false };
  const actor = item.actor;
  if (!actor || item.type !== "move") return { handled: false };
  const tuner = getTunerItem(actor);
  if (!tuner || item.id !== tuner.id) return { handled: false };

  if (getCount(actor) < DISCHARGE_OPTIONS[0]) {
    ui.notifications.warn(`${actor.name}: 잔류 마력이 부족합니다(방출에는 최소 ${DISCHARGE_OPTIONS[0]} 필요).`);
    return { handled: true, value: undefined };
  }
  const castMove = findCastMove(actor);
  if (!castMove) {
    ui.notifications.warn(`${actor.name}: '주문 시전' 액션을 찾지 못했습니다.`);
    return { handled: true, value: undefined };
  }
  const choice = await promptDischarge(actor, tuner);
  if (!choice) return { handled: true, value: undefined };

  setContext(actor, { discharge: choice.n, piercing: choice.piercing });
  try {
    return { handled: true, value: await castMove.roll() };
  } finally {
    // 주문 고르기에서 취소하면 판정 없이 끝난다 — 방출도 없던 일로 한다.
    // (판정을 굴렸으면 결과 처리는 채팅 카드 쪽에서 이어지므로 건드리지 않는다)
    const ctx = getContext(actor);
    if (ctx && !ctx.rolled) clearContext(actor);
  }
}

// ---- dw-automation 주문 시전 흐름에 끼어들기 (registerSpellCastHandler) ----

const spellCastHandler = {
  // 방출 중이면 마탄만 고를 수 있다
  filterSpells({ actor, spells }) {
    if (!getTunerItem(actor)) return undefined;
    const ctx = getContext(actor);
    if (!ctx?.discharge || ctx.result) return undefined;
    return spells.filter((s) => isMagicMissile(s));
  },

  // 과열 1당 마탄 판정 -1
  preRoll({ actor, spell }) {
    if (!getTunerItem(actor) || !isMagicMissile(spell)) return 0;
    const ctx = getContext(actor);
    if (ctx?.discharge && !ctx.result) setContext(actor, { ...ctx, rolled: true });
    return -getHeat(actor);
  },

  async resolved({ actor, spell, result }) {
    const tuner = getTunerItem(actor);
    if (!tuner || !isMagicMissile(spell)) return;

    const ctx = getContext(actor) ?? {};
    const hit = result === "success" || result === "partial";
    let heat = Math.max(0, getHeat(actor) - 1);
    let count = getCount(actor);
    const notes = [];

    if (ctx.discharge && !ctx.result) {
      const n = Number(ctx.discharge);
      count -= n;
      if (hit) {
        const dice = n / 2;
        heat += dice;
        await setSpellDamageBonus(actor, `${dice}d4`);
        const form = n >= 4 ? "일직선 관통 광선(경로상 대상 전원)" : "단일 대상 강화 마탄";
        notes.push(`방출 ${n}: 마탄 피해 +${dice}d4, ${form}`);
        if (ctx.piercing) notes.push("약점을 파악한 마법적 존재 대상 — 이 피해는 방어를 무시합니다");
        setContext(actor, { ...ctx, result });
      } else {
        notes.push(`방출 ${n}: 실패 — 카운트만 소모되고 과열은 쌓이지 않습니다`);
        clearContext(actor);
      }
    } else {
      const gain = result === "success" ? 3 : result === "partial" ? 1 : 0;
      if (gain) notes.push(`잔류 마력 +${gain}`);
      count += gain;
      clearContext(actor);
    }

    await setState(actor, { count, heat });
    notes.push(`잔류 마력 ${count} · 과열 ${heat}`);
    announceActionApplied(actor, tuner.name, notes.join(" / "));
  }
};

// 방출 피해 카드에 "방어 무시"를 붙인다(관통 파워업). dw-automation의 주문
// 피해 카드는 dwauto-raw-tags 문단의 태그로 방어 무시 여부를 전달한다.
function onPreCreateChatMessage(message, data, options, userId) {
  if (userId !== game.user.id) return;
  const content = String(message.content ?? "");
  if (!content.includes("chat-damage-buttons")) return;
  const actor = game.actors.get(message.speaker?.actor);
  if (!actor) return;
  const ctx = getContext(actor);
  if (!ctx?.discharge || !ctx.result) return;
  if (ctx.piercing && !content.includes("ignores armor")) {
    const tagged = content.replace(/(<\/h3>)/, `$1<p class="dwauto-raw-tags">ignores armor</p>`);
    message.updateSource({ content: tagged });
  }
  clearContext(actor);
}

// ---- 시트 배지 ----

function badge(cls, text, title, on) {
  return $(`<a class="tag ${cls}${on ? " dwauto-guilty-gear-gauge-on" : ""}" title="${title}">${text}</a>`);
}

function onRenderActorSheet(app, html) {
  if (game.system.id !== "dungeonworld") return;
  const actor = app.actor;
  if (!actor || actor.type !== "character") return;
  const tuner = getTunerItem(actor);
  if (!tuner) return;
  const $html = html instanceof jQuery ? html : $(html);
  const $item = $html.find(`.item[data-item-id="${tuner.id}"]`);
  if (!$item.length) return;

  const $tags = getOrCreateTagsContainer($item);
  $tags.find(".nomals-tuner-badge").remove();

  const count = getCount(actor);
  const heat = getHeat(actor);
  const $state = badge(
    "nomals-tuner-badge",
    `잔류 마력 ${count} · 과열 ${heat}`,
    "클릭해서 직접 조정",
    count >= DISCHARGE_OPTIONS[0]
  );
  $tags.append($state);
  if (actor.isOwner) {
    $state.on("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await promptEditState(actor);
    });
  }

  if (!game.user.isGM) return;
  const toggles = [[POWERUP_PIERCING, "관통"]];
  for (const [key, label] of toggles) {
    const on = powerUp(tuner, key);
    const $b = badge("nomals-tuner-badge", `${label} ${on ? "켜짐" : "꺼짐"}`, "GM 전용: 파워업 켜기/끄기", on);
    $b.on("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await tuner.setFlag(MODULE_ID, key, !on);
    });
    $tags.append($b);
  }
}

function onUpdateActor(actor, changes) {
  const flat = foundry.utils.flattenObject(changes);
  const touched = Object.keys(flat).some((k) => k.includes(`${MODULE_ID}.${COUNT_FLAG}`) || k.includes(`${MODULE_ID}.${HEAT_FLAG}`));
  if (touched) actor.sheet?.rendered && actor.sheet.render(false);
}

function onUpdateItem(item) {
  if (isTunerItem(item) && item.actor?.sheet?.rendered) item.actor.sheet.render(false);
}

export function registerArcaneTuner() {
  Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
  Hooks.on("renderActorSheet", onRenderActorSheet);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("updateItem", onUpdateItem);
  Hooks.once("ready", () => {
    // dw-automation이 ready에서 API를 노출하므로, 순서가 늦으면 한 번 더 시도한다
    const tryRegister = () => {
      const register = game.modules.get(DW_AUTOMATION_MODULE_ID)?.api?.registerSpellCastHandler;
      if (typeof register !== "function") return false;
      register(spellCastHandler);
      return true;
    };
    if (tryRegister()) return;
    setTimeout(() => {
      if (!tryRegister()) console.warn("nomals-dw-homebrew-automation | dw-automation에 registerSpellCastHandler가 없어 앱솔랩스 튜너의 마탄 연동이 꺼집니다(dw-automation을 업데이트하세요).");
    }, 1000);
  });
}
