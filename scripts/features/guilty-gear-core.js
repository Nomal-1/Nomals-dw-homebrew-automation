import { MODULE_ID, SETTINGS } from "../constants.js";
import { getMoveCardInfo, announceActionApplied, getOrCreateTagsContainer, isMoveItemDisabled } from "../lib/dw-api.js";
import {
  isGuiltyGearEnabled,
  splitCommaList,
  hasGuiltyGear,
  hasStrive,
  getActorLevel,
  getGauge,
  getGaugeMax,
  setGauge,
  addGauge,
  ensureGaugeInitialized,
  isDragonInstallActive,
  setDragonInstallActive,
  getAskMode,
  cycleAskMode,
  DIRE_ECLAIR_ASK_MODE_FLAG
} from "../lib/guilty-gear-state.js";
import {
  GUILTY_GEAR_MOVE_NAME,
  STRIVE_MOVE_NAME,
  GUILTY_GEAR_ITEM,
  STRIVE_ITEM,
  GUILTY_GEAR_UNLOCK_ITEMS,
  STRIVE_UNLOCK_ITEMS,
  DRAGON_INSTALL_MOVE_NAME,
  DIRE_ECLAIR_MOVE_NAME
} from "../data/guilty-gear-items.js";
import { applyGlowFilter, clearGlowFilter } from "../lib/token-magic-fx.js";

// 게이지가 충전됐거나(3 이상) 드래곤 인스톨이 발동 중인 동안 Token Magic FX로
// 토큰에 발광 필터를 얹는다(안 깔려 있으면 조용히 건너뜀 - lib/token-magic-fx.js
// 참고). 마비(status-effects.js, 노란색)와 겹치지 않도록 색을 구분한다: 게이지
// 충전은 은은한 파란색, 드래곤 인스톨은 강렬한 빨강/주황. 두 상태가 동시에
// 성립하면(예: 드래곤 인스톨 중 게이지가 다시 3 이상 쌓인 경우) 더 극적인
// 드래곤 인스톨 쪽만 표시한다.
const GAUGE_CHARGED_FILTER_ID = "nomalsDwHomebrewGaugeCharged";
const DRAGON_INSTALL_FILTER_ID = "nomalsDwHomebrewDragonInstall";
const GAUGE_CHARGED_THRESHOLD = 3;

async function syncGuiltyGearTokenFx(actor) {
  if (!hasGuiltyGear(actor)) {
    await clearGlowFilter(actor, GAUGE_CHARGED_FILTER_ID);
    await clearGlowFilter(actor, DRAGON_INSTALL_FILTER_ID);
    return;
  }

  if (isDragonInstallActive(actor)) {
    await clearGlowFilter(actor, GAUGE_CHARGED_FILTER_ID);
    await applyGlowFilter(actor, DRAGON_INSTALL_FILTER_ID, {
      color1: 0xff3300,
      color2: 0xffaa00,
      outerStrength: 6,
      innerStrength: 2,
      loopDuration: 900
    });
    return;
  }

  await clearGlowFilter(actor, DRAGON_INSTALL_FILTER_ID);
  if (getGauge(actor) >= GAUGE_CHARGED_THRESHOLD) {
    await applyGlowFilter(actor, GAUGE_CHARGED_FILTER_ID, {
      color1: 0x2299ff,
      color2: 0x99e6ff,
      outerStrength: 3,
      innerStrength: 1,
      loopDuration: 2000
    });
  } else {
    await clearGlowFilter(actor, GAUGE_CHARGED_FILTER_ID);
  }
}

// 길티기어를 배우면 게이지를 초기화하고 스턴엣지/다이어 에클라/폴트리스
// 디펜스 세 기술을 한 번에 심는다. 스트라이브도 같은 방식(요구 조건은
// requiresLevel/requiresMove 필드에 이미 적어뒀지만, 실제 게이팅은 레벨업
// 창 주입 쪽에서 하고 여기서는 "이미 심어져 있으면 다시 안 심는다"만
// 확인한다 — GM이 아이템을 직접 드래그해서 줘도 정상 동작하게 하기 위함).
async function grantUnlockSet(actor, items) {
  const toCreate = items.filter((item) => !actor.items.some((i) => i.type === "move" && i.name === item.name));
  if (toCreate.length > 0) {
    await actor.createEmbeddedDocuments("Item", toCreate);
  }
  return toCreate.map((i) => i.name);
}

async function onCreateItem(item, options, userId) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;
  if (item.type !== "move") return;
  if (userId !== game.user.id) return;
  if (isMoveItemDisabled(item)) return;

  const actor = item.parent;
  if (!actor || actor.documentName !== "Actor" || actor.type !== "character") return;

  const guiltyGearNames = splitCommaList(SETTINGS.GUILTY_GEAR_MOVE_NAMES);
  const striveNames = splitCommaList(SETTINGS.STRIVE_MOVE_NAMES);

  if (guiltyGearNames.includes(item.name)) {
    await ensureGaugeInitialized(actor);
    const granted = await grantUnlockSet(actor, GUILTY_GEAR_UNLOCK_ITEMS);
    if (granted.length > 0) {
      announceActionApplied(actor, item.name, game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.Unlocked", { moves: granted.join(", ") }));
    }
    return;
  }

  if (striveNames.includes(item.name)) {
    const granted = await grantUnlockSet(actor, STRIVE_UNLOCK_ITEMS);
    if (granted.length > 0) {
      announceActionApplied(actor, item.name, game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.Unlocked", { moves: granted.join(", ") }));
    }
  }
}

// 접근전 판정 결과 7 이상 → 게이지 +1. "접근전"으로 칠 무브 이름은 GM이
// 직접 관리하는 목록(GUILTY_GEAR_MELEE_MOVE_NAMES)으로 판정한다 — 번역된
// 자유 텍스트로 분기하지 않는다는 원칙(ARCHITECTURE.md 2번) 그대로.
function onCreateChatMessageGaugeGain(message, options, userId) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;
  if (userId !== game.user.id) return;

  const info = getMoveCardInfo(message);
  if (!info) return;
  const { actor, title, rollTotal } = info;
  if (actor.type !== "character") return;
  if (!hasGuiltyGear(actor)) return;

  const meleeNames = splitCommaList(SETTINGS.GUILTY_GEAR_MELEE_MOVE_NAMES);
  if (!meleeNames.includes(title) && !meleeNames.includes(info.originalTitle)) return;

  const threshold = Number(game.settings.get(MODULE_ID, SETTINGS.GAUGE_GAIN_MELEE_THRESHOLD)) || 7;
  if (!Number.isFinite(rollTotal) || rollTotal < threshold) return;
  addGauge(actor, 1).then(({ next, delta }) => {
    if (delta <= 0) return; // 이미 가득 참
    announceActionApplied(actor, GUILTY_GEAR_MOVE_NAME, game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.GaugeGained", { gauge: next }));
  });
}

// HP가 줄었는지 판단하려면 "바뀌기 직전 HP"가 필요하다. 예전에는 preUpdateActor
// 에서 액터별 Map에 적어 두고 updateActor에서 꺼냈는데, 갱신이 취소되거나
// 값이 그대로라 updateActor가 끝내 불리지 않으면 그 기록이 남아 있다가
// 한참 뒤 회복(연고 등) 때 "피해"로 잘못 계산됐다(세션 1의 00:41 게이지 +1).
// 이제는 모든 클라이언트가 캐릭터의 마지막 HP를 늘 들고 있다가(접속 직후 한 번
// 채우고, HP가 바뀔 때마다 갱신) 그 값과 비교한다. 실제로 반영된 갱신만
// updateActor를 부르므로, 취소된 갱신이 흔적을 남기지 않는다.
const lastKnownHp = new Map();

function readHp(actor) {
  return Number(actor.system?.attributes?.hp?.value ?? 0);
}

function rememberAllCharacterHp() {
  for (const actor of game.actors ?? []) {
    if (actor.type === "character") lastKnownHp.set(actor.uuid, readHp(actor));
  }
}

function onUpdateActorGaugeAndDragonInstall(actor, changes, options, userId) {
  if (game.system.id !== "dungeonworld") return;
  if (actor.type !== "character") return;

  const flat = foundry.utils.flattenObject(changes);
  const newHpRaw = flat["system.attributes.hp.value"];
  if (newHpRaw === undefined) return;

  // 모든 클라이언트가 기록은 갱신한다(다음 비교의 기준). 처리 자체는 갱신한 사람만.
  const oldHp = lastKnownHp.get(actor.uuid);
  const newHp = readHp(actor);
  lastKnownHp.set(actor.uuid, newHp);

  if (!isGuiltyGearEnabled()) return;
  if (userId !== game.user.id) return;

  if (hasGuiltyGear(actor) && Number.isFinite(oldHp) && oldHp - newHp > 0) {
    addGauge(actor, 1).then(({ next, delta }) => {
      if (delta <= 0) return; // 이미 가득 참
      announceActionApplied(actor, GUILTY_GEAR_MOVE_NAME, game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.GaugeGainedFromDamage", { gauge: next }));
    });
  }

  maybeToggleDragonInstall(actor).then(() => syncGuiltyGearTokenFx(actor));
}

function onCreateActorRememberHp(actor) {
  if (actor.type === "character") lastKnownHp.set(actor.uuid, readHp(actor));
}

// 드래곤 인스톨: HP <= 최대치의 30%(반올림) + 게이지 5(가득) → 자동 발동.
// HP가 다시 30%를 넘으면 즉시 해제. 게이지가 5 밑으로 내려가도(폴트리스
// 디펜스로 실제 소비되는 경우 포함) 이미 켜진 드래곤 인스톨은 꺼지지
// 않는다 — 원문상 해제 조건은 HP 회복뿐이다.
async function maybeToggleDragonInstall(actor) {
  if (!hasStrive(actor)) return;

  const hp = Number(actor.system.attributes?.hp?.value ?? 0);
  const maxHp = Number(actor.system.attributes?.hp?.max ?? 0);
  if (maxHp <= 0) return;

  const percent = Number(game.settings.get(MODULE_ID, SETTINGS.DRAGON_INSTALL_HP_PERCENT)) || 30;
  const threshold = Math.round(maxHp * (percent / 100));
  const active = isDragonInstallActive(actor);

  if (!active && hp <= threshold && getGauge(actor) >= getGaugeMax(actor)) {
    await setDragonInstallActive(actor, true);
    announceActionApplied(actor, DRAGON_INSTALL_MOVE_NAME, game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.DragonInstallActivated"));
  } else if (active && hp > threshold) {
    await setDragonInstallActive(actor, false);
    announceActionApplied(actor, DRAGON_INSTALL_MOVE_NAME, game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.DragonInstallDeactivated"));
  }
}

// 게이지가 판정(접근전 7+ 등)이 아니라 아이템 부여 직후 바로 5로 채워지는
// 경우는 없지만, 혹시 GM이 직접 게이지를 5로 맞춘 뒤 HP가 이미 30% 이하인
// 상태였다면 그 즉시 드래곤 인스톨이 켜지도록, 게이지 변경 자체도 감시한다.
function onUpdateActorGaugeChangeCheck(actor, changes, options, userId) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;
  if (actor.type !== "character") return;
  if (userId !== game.user.id) return;

  const flat = foundry.utils.flattenObject(changes);
  if (!("system.attributes.resource1.value" in flat)) return;

  maybeToggleDragonInstall(actor).then(() => syncGuiltyGearTokenFx(actor));
}

// 게이지를 직접 맞추는 창(DialogV2, 12+). 확인하면 숫자, 취소·닫기면 null.
async function promptSetGauge(current, max) {
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: "NOMALS_DW_HOMEBREW.GuiltyGear.AdjustGaugeTitle" },
    content: `
      <div class="form-group">
        <label>${game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.AdjustGaugeLabel", { max })}</label>
        <input type="number" name="amount" value="${current}" min="0" max="${max}" autofocus>
      </div>
    `,
    buttons: [
      {
        action: "ok",
        label: "NOMALS_DW_HOMEBREW.Confirm",
        default: true,
        callback: (event, button) => Math.max(0, Math.min(max, Number(button.form.elements.amount.value) || 0))
      },
      { action: "cancel", label: "NOMALS_DW_HOMEBREW.Cancel" }
    ],
    rejectClose: false
  });
  // 취소는 "cancel"(버튼 이름), 창 닫기는 null이 돌아온다
  return typeof result === "number" ? result : null;
}

// 스턴엣지/다이어 에클라 옆에 "항상 적용/매번 묻기/항상 미적용" 순환 배지를
// 붙인다. 클릭할 때마다 다음 모드로 넘어간다(dw-automation의 "자동 아니오"
// 토글과 같은 패턴). 실제로 이 모드를 참조하는 로직은
// features/guilty-gear-attacks.js에 있다.
const ASK_MODE_LABEL_KEYS = {
  always: "NOMALS_DW_HOMEBREW.GuiltyGear.AskModeAlways",
  ask: "NOMALS_DW_HOMEBREW.GuiltyGear.AskModeAsk",
  never: "NOMALS_DW_HOMEBREW.GuiltyGear.AskModeNever"
};

function appendAskModeBadge($item, actor, flagKey, defaultMode, badgeClass) {
  const $tags = getOrCreateTagsContainer($item);
  $tags.find(`.${badgeClass}`).remove();

  const mode = getAskMode(actor, flagKey, defaultMode);
  const label = game.i18n.localize(ASK_MODE_LABEL_KEYS[mode]);
  const $badge = $(
    `<a class="tag ${badgeClass}${mode !== "always" ? " dwauto-guilty-gear-askmode-on" : ""}" title="${game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.AskModeBadgeTitle")}">${label}</a>`
  );
  $tags.append($badge);

  if (actor.isOwner) {
    $badge.on("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await cycleAskMode(actor, flagKey, defaultMode);
    });
  }
}

// 길티기어 무브 옆에 "게이지 N/5" 배지를 붙인다(요청하신 "액션명 옆 토글"에
// 해당). 소유자는 클릭해서 원하는 값으로 바로 맞출 수 있다 — 실제 판정에
// 따른 자동 증감(접근전 7+, 피격, 폴트리스 디펜스 소비 등)과 별개로 GM/
// 플레이어가 수동 보정할 창구가 항상 필요하기 때문(dw-automation의 방어
// 예비 배지와 같은 패턴). 드래곤 인스톨 배지는 읽기 전용 표시만 한다 —
// 자동으로만 켜지고 꺼진다.
function onRenderActorSheet(app, html) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;

  const actor = app.actor;
  if (actor.type !== "character") return;
  if (!hasGuiltyGear(actor)) return;

  const guiltyGearItem = actor.items.find((i) => i.type === "move" && splitCommaList(SETTINGS.GUILTY_GEAR_MOVE_NAMES).includes(i.name));
  if (guiltyGearItem) {
    const $item = html.find(`.item[data-item-id="${guiltyGearItem.id}"]`);
    if ($item.length) {
      const $tags = getOrCreateTagsContainer($item);
      $tags.find(".dwauto-guilty-gear-gauge-badge").remove();

      const gauge = getGauge(actor);
      const max = getGaugeMax(actor);
      const $badge = $(
        `<a class="tag dwauto-guilty-gear-gauge-badge${gauge > 0 ? " dwauto-guilty-gear-gauge-on" : ""}" title="${game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.GaugeBadgeTitle")}">${game.i18n.format("NOMALS_DW_HOMEBREW.GuiltyGear.GaugeLabelValue", { gauge, max })}</a>`
      );
      $tags.append($badge);

      if (actor.isOwner) {
        $badge.on("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          const next = await promptSetGauge(gauge, max);
          if (next !== null) await setGauge(actor, next);
        });
      }
    }
  }

  const dragonInstallItem = actor.items.find((i) => i.type === "move" && i.name === DRAGON_INSTALL_MOVE_NAME);
  if (dragonInstallItem) {
    const $item = html.find(`.item[data-item-id="${dragonInstallItem.id}"]`);
    if ($item.length) {
      const $tags = getOrCreateTagsContainer($item);
      $tags.find(".dwauto-dragon-install-badge").remove();

      const active = isDragonInstallActive(actor);
      const $badge = $(
        `<a class="tag dwauto-dragon-install-badge${active ? " dwauto-dragon-install-on" : ""}">${game.i18n.localize(active ? "NOMALS_DW_HOMEBREW.GuiltyGear.DragonInstallOn" : "NOMALS_DW_HOMEBREW.GuiltyGear.DragonInstallOff")}</a>`
      );
      $tags.append($badge);
    }
  }

  const direEclairItem = actor.items.find((i) => i.type === "move" && i.name === DIRE_ECLAIR_MOVE_NAME);
  if (direEclairItem) {
    const $item = html.find(`.item[data-item-id="${direEclairItem.id}"]`);
    if ($item.length) {
      appendAskModeBadge($item, actor, DIRE_ECLAIR_ASK_MODE_FLAG, "ask", "dwauto-guilty-gear-dire-eclair-askmode-badge");
    }
  }
}

// ---- 레벨업 창 주입 (dw-automation features/level-up-info.js와 같은 패턴) ----
// 던전월드 시스템의 레벨업 대화상자는 클래스 컴펜디엄 무브만 목록에 띄우므로
// 완전 신규 홈브루 액션인 길티기어/스트라이브는 그 목록에 애초에 나올 수
// 없다. 대신 같은 대화상자 안에 별도 섹션을 만들어 "배우기" 버튼을 붙인다.
let lastLevelUpActor = null;

function buildLevelUpSection(actor) {
  const rows = [];

  if (!hasGuiltyGear(actor)) {
    const learners = splitCommaList(SETTINGS.GUILTY_GEAR_LEARNER_NAMES);
    if (learners.length === 0 || learners.includes(actor.name)) {
      rows.push({ name: GUILTY_GEAR_MOVE_NAME, key: "guiltyGear" });
    }
  } else {
    const striveNames = splitCommaList(SETTINGS.STRIVE_MOVE_NAMES);
    const alreadyHasStrive = actor.items.some((i) => i.type === "move" && striveNames.includes(i.name));
    const requiredLevel = Number(game.settings.get(MODULE_ID, SETTINGS.STRIVE_REQUIRED_LEVEL)) || 6;
    if (!alreadyHasStrive && getActorLevel(actor) >= requiredLevel) {
      rows.push({ name: STRIVE_MOVE_NAME, key: "strive" });
    }
  }

  return rows;
}

async function learnGuiltyGearRow(actor, key) {
  const item = key === "guiltyGear" ? GUILTY_GEAR_ITEM : key === "strive" ? STRIVE_ITEM : null;
  if (!item) return;
  if (actor.items.some((i) => i.type === "move" && i.name === item.name)) return;
  await actor.createEmbeddedDocuments("Item", [item]);
}

function injectLevelUpSection(html, actor) {
  if (!actor) return;
  if (html.find(".dwauto-guilty-gear-levelup").length) return;

  const rows = buildLevelUpSection(actor);
  if (rows.length === 0) return;

  const items = rows
    .map(
      (row) => `
        <li class="dwauto-guilty-gear-levelup-item">
          <div class="selection-content">
            <h3>${row.name}</h3>
            <button type="button" class="dwauto-guilty-gear-learn" data-key="${row.key}">${game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.LearnButton")}</button>
          </div>
        </li>
      `
    )
    .join("");

  const $section = $(`
    <section class="cell dwauto-guilty-gear-levelup">
      <h2>${game.i18n.localize("NOMALS_DW_HOMEBREW.GuiltyGear.LevelUpSectionTitle")}</h2>
      <ul class="items-list">${items}</ul>
    </section>
  `);

  $section.find(".dwauto-guilty-gear-learn").on("click", async (event) => {
    const key = event.currentTarget.dataset.key;
    await learnGuiltyGearRow(actor, key);
    $(event.currentTarget).closest("li").remove();
  });

  const $advancedSection = html.find(".cell--advanced_moves").last();
  if ($advancedSection.length) {
    $advancedSection.after($section);
  } else {
    html.find(".dialog-content").first().append($section);
  }
}

function onRenderDialog(app, html) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;
  if (!html.find('input[data-type="move"]').length) return;

  injectLevelUpSection(html, lastLevelUpActor);
}

function onRenderActorSheetTrackLevelUp(app, html) {
  if (game.system.id !== "dungeonworld") return;
  if (!isGuiltyGearEnabled()) return;

  html.find(".clickable-level-up").off("click.dwautoGuiltyGearLevelUp").on("click.dwautoGuiltyGearLevelUp", () => {
    lastLevelUpActor = app.actor;
  });
}

export function registerGuiltyGearCore() {
  Hooks.on("createItem", onCreateItem);
  Hooks.on("createChatMessage", onCreateChatMessageGaugeGain);
  Hooks.once("ready", rememberAllCharacterHp);
  Hooks.on("createActor", onCreateActorRememberHp);
  Hooks.on("updateActor", onUpdateActorGaugeAndDragonInstall);
  Hooks.on("updateActor", onUpdateActorGaugeChangeCheck);
  Hooks.on("renderActorSheet", onRenderActorSheet);
  Hooks.on("renderActorSheet", onRenderActorSheetTrackLevelUp);
  Hooks.on("renderDialog", onRenderDialog);
}
