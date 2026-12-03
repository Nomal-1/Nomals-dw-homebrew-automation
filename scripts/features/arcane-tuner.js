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
//   분석 — 무력화된 마법적 존재에 손을 대고 상황 파악을 하면 +1, 서로 다른
//          개체 3마리(숙달 시 1마리)를 조사하면 그 종의 약점·특징 하나 공개.
//
// 주문 시전 이후의 흐름(주문 고르기, 피해 굴림)은 dw-automation의 Cast a
// Spell 자동화가 담당한다. 이 파일은 그 앞뒤(판정 보정, 결과 카드, 주문
// 고르기 창)에서만 개입한다. 방출 추가 피해는 dw-automation이 다음 주문
// 피해 굴림에 한 번 더하는 대기 보너스(pendingSpellEffectBonus)로 넘긴다.
import { MODULE_ID, DW_AUTOMATION_MODULE_ID } from "../constants.js";
import { getMoveCardInfo, announceActionApplied, getOrCreateTagsContainer, isMoveItemDisabled } from "../lib/dw-api.js";

export const TUNER_NAMES = ["앱솔랩스 튜너", "아케인셰이드 튜너"];
const TUNER_FLAG = "arcaneTuner"; // 아이템 플래그: true면 이름과 무관하게 튜너로 본다
const POWERUP_PIERCING = "tunerPiercing";
const POWERUP_ANALYSIS = "tunerAnalysis";
const POWERUP_ANALYSIS_MASTERY = "tunerAnalysisMastery";

const COUNT_FLAG = "tunerCount";
const HEAT_FLAG = "tunerHeat";
const CONTEXT_FLAG = "tunerCastContext";
const ANALYSIS_FLAG = "tunerAnalysisLog"; // { [종 이름]: [조사한 개체 id...] }

const CONTEXT_TTL_MS = 3 * 60 * 1000;
const DISCHARGE_OPTIONS = [2, 4, 6];
const SPELL_BONUS_FLAG = "pendingSpellEffectBonus"; // dw-automation의 lib/spell-effect-bonus-state.js
const SPELL_BONUS_SOURCE = "앱솔랩스 튜너 방출";

const MAGIC_MISSILE_NAMES = ["마탄", "Magic Missile"];
const DEFAULT_CAST_NAMES = ["주문 시전", "Cast A Spell", "Cast a Spell"];
const DEFAULT_DISCERN_NAMES = ["상황 파악", "Discern Realities"];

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

function titleMatches(title, originalTitle, names) {
  return names.includes(title) || (originalTitle != null && names.includes(originalTitle));
}

function castNames() {
  return dwAutomationList("castSpellMoveNames", DEFAULT_CAST_NAMES);
}

function discernNames() {
  return dwAutomationList("discernRealitiesMoveNames", DEFAULT_DISCERN_NAMES);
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

function getContext(actor) {
  const ctx = actor.getFlag(MODULE_ID, CONTEXT_FLAG);
  if (!ctx) return null;
  if (Date.now() - (Number(ctx.at) || 0) > CONTEXT_TTL_MS) return null;
  return ctx;
}

// setFlag은 객체를 기존 값에 병합하므로, 이전 판정의 result/resolved 같은
// 키가 남지 않도록 모든 키를 항상 명시해서 쓴다.
const CONTEXT_DEFAULTS = {
  discharge: 0,
  piercing: false,
  magic: false,
  heatAtRoll: 0,
  result: null,
  resolved: false,
  spellChosen: false,
  piercingApplied: false
};

async function setContext(actor, ctx) {
  await actor.setFlag(MODULE_ID, CONTEXT_FLAG, { ...CONTEXT_DEFAULTS, ...ctx, at: Date.now() });
}

async function clearContext(actor) {
  if (actor.getFlag(MODULE_ID, CONTEXT_FLAG) !== undefined) await actor.unsetFlag(MODULE_ID, CONTEXT_FLAG);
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

async function clearOurSpellDamageBonus(actor) {
  const pending = actor.getFlag(DW_AUTOMATION_MODULE_ID, SPELL_BONUS_FLAG);
  if (pending?.source === SPELL_BONUS_SOURCE) await actor.unsetFlag(DW_AUTOMATION_MODULE_ID, SPELL_BONUS_FLAG);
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

async function promptIsMagicMissile(heat) {
  return foundry.applications.api.DialogV2.confirm({
    window: { title: "앱솔랩스 튜너 — 과열" },
    content: `<p>과열 <b>${heat}</b>이 남아 있습니다. 이번 주문 시전이 <b>마탄</b>인가요?</p><p>예를 고르면 판정에 -${heat}을 받고, 판정 후 과열이 1 줄어듭니다.</p>`,
    rejectClose: false
  });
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

// ---- 판정 직전 개입 (guilty-gear-attacks.js의 단일 wrapper에서 호출) ----

// 처리했으면 { handled: true, value }를, 아니면 { handled: false }를 돌려준다.
export async function handleTunerRoll(item, wrapped, args) {
  if (game.system.id !== "dungeonworld") return { handled: false };
  const actor = item.actor;
  if (!actor || item.type !== "move") return { handled: false };
  const tuner = getTunerItem(actor);
  if (!tuner) return { handled: false };

  // 1) 튜너 액션 클릭 = 방출
  if (item.id === tuner.id) {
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
    await setContext(actor, { discharge: choice.n, piercing: choice.piercing, magic: true, heatAtRoll: getHeat(actor) });
    return { handled: true, value: await castMove.roll() };
  }

  // 2) 주문 시전: 마탄이면 과열 페널티
  if (nameMatches(item, castNames())) {
    let ctx = getContext(actor);
    const heat = getHeat(actor);
    if (!ctx || !ctx.discharge || ctx.resolved) {
      let magic = false;
      if (heat > 0) magic = !!(await promptIsMagicMissile(heat));
      ctx = { discharge: 0, piercing: false, magic, heatAtRoll: heat };
      await setContext(actor, ctx);
    } else if (ctx.heatAtRoll !== heat) {
      ctx = { ...ctx, heatAtRoll: heat };
      await setContext(actor, ctx);
    }

    if (ctx.magic && heat > 0) {
      const original = item.system.rollMod;
      item.system.rollMod = (Number(original) || 0) - heat;
      try {
        return { handled: true, value: await wrapped(...args) };
      } finally {
        item.system.rollMod = original;
      }
    }
    return { handled: false };
  }

  // 3) 상황 파악: [분석] 파워업
  if (powerUp(tuner, POWERUP_ANALYSIS) && nameMatches(item, discernNames())) {
    const bonus = await promptAnalysis(actor, tuner);
    if (bonus > 0) {
      const original = item.system.rollMod;
      item.system.rollMod = (Number(original) || 0) + bonus;
      try {
        return { handled: true, value: await wrapped(...args) };
      } finally {
        item.system.rollMod = original;
      }
    }
  }

  return { handled: false };
}

// ---- 판정 결과 카드 ----

async function onCastResult(actor, tuner, result) {
  const ctx = getContext(actor);
  if (!ctx || ctx.resolved) return;

  const hit = result === "success" || result === "partial";
  let heat = ctx.magic ? Math.max(0, (Number(ctx.heatAtRoll) || 0) - 1) : getHeat(actor);
  let count = getCount(actor);
  const notes = [];

  if (ctx.discharge) {
    const n = Number(ctx.discharge);
    count -= n;
    if (hit) {
      const dice = n / 2;
      heat += dice;
      await setSpellDamageBonus(actor, `${dice}d4`);
      const form = n >= 4 ? "일직선 관통 광선(경로상 대상 전원)" : "단일 대상 강화 마탄";
      notes.push(`방출 ${n}: 마탄 피해 +${dice}d4, ${form}`);
      if (ctx.piercing) notes.push("약점을 파악한 마법적 존재 대상 — 이 피해는 방어를 무시합니다");
    } else {
      await clearOurSpellDamageBonus(actor);
      notes.push(`방출 ${n}: 실패 — 카운트만 소모되고 과열은 쌓이지 않습니다`);
    }
  }

  await setState(actor, { count, heat });
  await setContext(actor, { ...ctx, result, resolved: true });

  if (ctx.magic || ctx.discharge) {
    notes.push(`잔류 마력 ${count} · 과열 ${heat}`);
    announceActionApplied(actor, tuner.name, notes.join(" / "));
  }
}

function onCreateChatMessage(message, options, userId) {
  if (game.system.id !== "dungeonworld") return;
  if (userId !== game.user.id) return;
  const info = getMoveCardInfo(message);
  if (!info?.actor) return;
  const { actor, title, originalTitle, result } = info;
  const tuner = getTunerItem(actor);
  if (!tuner) return;

  if (titleMatches(title, originalTitle, castNames())) {
    onCastResult(actor, tuner, result);
  }
}

// 방출 피해 카드에 "방어 무시"를 붙인다(관통 파워업). dw-automation의 주문
// 피해 카드는 dwauto-raw-tags 문단의 태그로 방어 무시 여부를 전달한다.
function onPreCreateChatMessage(message, data, options, userId) {
  if (userId !== game.user.id) return;
  const content = String(message.content ?? "");
  if (!content.includes("chat-damage-buttons")) return;
  const actor = game.actors.get(message.speaker?.actor);
  if (!actor) return;
  const ctx = getContext(actor);
  if (!ctx?.discharge || !ctx.piercing || !ctx.resolved || ctx.piercingApplied) return;
  if (!(ctx.result === "success" || ctx.result === "partial")) return;
  if (content.includes("ignores armor")) return;
  const tagged = content.replace(/(<\/h3>)/, `$1<p class="dwauto-raw-tags">ignores armor</p>`);
  message.updateSource({ content: tagged });
  setContext(actor, { ...ctx, piercingApplied: true });
}

// ---- 주문 고르기 창(dw-automation Cast a Spell) ----

function findActorForSpellIds(ids) {
  for (const actor of game.actors) {
    if (!actor.isOwner) continue;
    if (!getTunerItem(actor)) continue;
    if (ids.some((id) => actor.items.has(id))) return actor;
  }
  return null;
}

function onRenderSpellChoice(app, element) {
  if (game.system.id !== "dungeonworld") return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const select = root?.querySelector?.('select[name="spell"]');
  if (!select) return;

  const ids = [...select.options].map((o) => o.value);
  const actor = findActorForSpellIds(ids);
  if (!actor) return;
  // 이 창은 판정 카드가 뜨자마자 열리므로, 우리 결과 처리(onCastResult)가
  // 아직 끝나지 않았을 수 있다. 결과는 확인 버튼을 누르는 시점에 읽는다.
  const ctx = getContext(actor);
  if (!ctx) return;

  // 마탄으로 선언했거나 방출 중이면 마탄을 미리 골라 둔다
  if (ctx.magic || ctx.discharge) {
    const mm = [...select.options].find((o) => isMagicMissile(actor.items.get(o.value)));
    if (mm) select.value = mm.value;
  }

  const okButton = root.querySelector('button[data-action="ok"]') ?? root.querySelector('button[data-button="ok"]') ?? root.querySelector("button.dialog-button.ok");
  if (!okButton || okButton.dataset.nomalsTuner) return;
  okButton.dataset.nomalsTuner = "1";
  okButton.addEventListener(
    "click",
    () => {
      const spell = actor.items.get(select.value);
      onSpellChosen(actor, spell);
    },
    { capture: true }
  );
}

async function onSpellChosen(actor, spell) {
  let ctx = getContext(actor);
  for (let i = 0; i < 20 && ctx && !ctx.resolved; i++) {
    await new Promise((r) => setTimeout(r, 100));
    ctx = getContext(actor);
  }
  if (!ctx?.resolved || ctx.spellChosen) return;
  await setContext(actor, { ...ctx, spellChosen: true });
  const tuner = getTunerItem(actor);
  if (!tuner) return;

  if (ctx.discharge) {
    if (!isMagicMissile(spell)) {
      await clearOurSpellDamageBonus(actor);
      ui.notifications.warn("방출은 마탄에만 붙습니다 — 이번 방출 추가 피해는 취소했습니다.");
    }
    return;
  }

  if (!isMagicMissile(spell)) return;
  const gain = ctx.result === "success" ? 3 : ctx.result === "partial" ? 1 : 0;
  if (!gain) return;
  const next = getCount(actor) + gain;
  await setState(actor, { count: next });
  announceActionApplied(actor, tuner.name, `잔류 마력 +${gain} → ${next}`);
}

// ---- [분석] 파워업 ----

async function promptAnalysis(actor, tuner) {
  const target = [...game.user.targets][0];
  const targetName = target?.actor?.name ?? target?.name ?? "";
  let speciesInput = targetName;
  const yes = await foundry.applications.api.DialogV2.confirm({
    window: { title: `${tuner.name} — [분석]` },
    content: `
      <p>무력화된(마비·기절·절명 등) 마법적 존재에 직접 손을 대고 조사하나요? 예를 고르면 이 판정에 +1.</p>
      <div class="form-group"><label>종 이름</label><input type="text" name="species" value="${foundry.utils.escapeHTML?.(targetName) ?? targetName}"></div>
      <p class="hint">${target ? "지금 타겟한 토큰을 이 개체로 기록합니다." : "토큰을 타겟해 두면 같은 개체를 두 번 세지 않습니다."}</p>
    `,
    yes: {
      callback: (event, button) => {
        speciesInput = String(button.form?.elements?.species?.value ?? "").trim();
        return true;
      }
    },
    rejectClose: false
  });
  if (!yes) return 0;

  const species = speciesInput || targetName || "이름 없는 종";
  const individual = target?.document?.uuid ?? target?.id ?? `manual-${Date.now()}`;
  const log = foundry.utils.deepClone(actor.getFlag(MODULE_ID, ANALYSIS_FLAG) ?? {});
  const seen = new Set(log[species] ?? []);
  seen.add(individual);
  log[species] = [...seen];
  await actor.setFlag(MODULE_ID, ANALYSIS_FLAG, log);

  const need = powerUp(tuner, POWERUP_ANALYSIS_MASTERY) ? 1 : 3;
  const notes = [`[분석] +1 · ${species} 조사 ${seen.size}/${need}`];
  if (seen.size >= need) notes.push("판정 없이 이 종의 약점이나 특징 하나가 공개됩니다(GM)");
  announceActionApplied(actor, tuner.name, notes.join(" / "));
  return 1;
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
  const toggles = [
    [POWERUP_PIERCING, "관통"],
    [POWERUP_ANALYSIS, "분석"],
    [POWERUP_ANALYSIS_MASTERY, "분석 숙달"]
  ];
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
  Hooks.on("createChatMessage", onCreateChatMessage);
  Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
  Hooks.on("renderDialogV2", onRenderSpellChoice);
  Hooks.on("renderDialog", onRenderSpellChoice);
  Hooks.on("renderActorSheet", onRenderActorSheet);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("updateItem", onUpdateItem);
}
