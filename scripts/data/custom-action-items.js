// 캐릭터 전용 홈브루 커스텀 액션의 무브 아이템 원본 데이터. GM이 설정의
// 컴펜디엄 만들기 버튼을 누르면 "홈브루 커스텀 액션" 월드 컴펜디엄에 들어가고,
// 필요할 때 거기서 캐릭터 시트로 끌어다 넣는다. 실제 동작은 features/의 해당
// 자동화가 이 이름을 보고 처리한다.
import { TUNER_NAMES } from "../features/arcane-tuner.js";

export const ABSOLAB_TUNER_ITEM = {
  name: TUNER_NAMES[0],
  type: "move",
  img: "icons/svg/lightning.svg",
  system: {
    description:
      "<p>님노르의 마법 총(초기형). 마탄 주문과는 독립된 장치로, 마탄을 쏠 때 남는 마력을 모아 두었다가 한꺼번에 방출한다.</p>" +
      "<p><strong>충전</strong>: 주문 시전으로 마탄을 쓸 때 10+이면 잔류 마력 +3, 7~9이면 +1.</p>" +
      "<p><strong>방출</strong>: 이 액션을 누르면 잔류 마력 2/4/6을 소모하고 곧바로 마탄을 시전한다. 소모는 결과와 무관하다. " +
      "7+이면 마탄 피해에 +1d4/+2d4/+3d4. 2는 단일 대상 강화 마탄, 4 이상은 일직선 관통 광선(경로상 대상 전원).</p>" +
      "<p><strong>과열</strong>: 방출이 7+이면 추가한 주사위 수만큼 과열이 쌓인다(6-이면 쌓이지 않는다). " +
      "과열 1당 마탄 시전 판정 -1, 마탄을 시전할 때마다 판정 후 1씩 줄어든다.</p>",
    rollType: "",
    rollMod: 0,
    requiresLevel: 0
  }
};

export const CUSTOM_ACTION_GROUPS = [{ folderName: "마법 총", items: [ABSOLAB_TUNER_ITEM] }];
