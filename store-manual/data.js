/* =========================================================
   백년식당 직원 매뉴얼 — 데이터 파일
   이 파일만 고치면 화면 내용이 바뀝니다. (수정은 사장님 → 포포)

   지금은 3개 파트(포장·주방·공통)의 카드를 모두 비운 빈 상태입니다.
   내용을 채울 때는 아래 SECTIONS 배열에 카드를 하나씩 추가하면 됩니다.

   카드 한 장의 모양:
     {
       id: "pack-main",              // 겹치지 않는 이름
       part: "pack",                 // "pack" | "kitchen" | "common"
       category: "메뉴 포장",         // 필터 칩으로 묶이는 분류
       title: "카드 제목",
       lead: "제목 아래 한 줄 설명",
       blocks: [ ... ]               // 본문 블록
     }

   본문 블록 종류 (blocks 안에 순서대로):
     { t: "p",      text: "문장" }
     { t: "note",   text: "회색 안내 상자" }
     { t: "ul",     items: ["...", "..."] }
     { t: "ol",     items: ["...", "..."] }
     { t: "warn",   title: "주의 제목", items: ["...", "..."] }
     { t: "table",  head: ["열1", "열2"], rows: [["값", "값"]], note: "표 아래 설명" }
     { t: "fields", title: "항목 제목", rows: [["항목 이름", "값"]] }
     { t: "check",  key: "pack-daily", items: ["체크 항목"] }   // 매일 자동 초기화
     { t: "recipes", items: [{ name: "메뉴 이름", rows: [["재료", "값"]] }] }

   아직 확정되지 않은 값은 [확인·입력 필요] 라고 적으면 화면에서 주황 배지로 표시됩니다.
   ========================================================= */

const MANUAL = {
  store: "백년식당 · 디에스 안산",
  version: "v0.2",
  updated: "2026-12-13",
  parts: [
    { id: "pack",    label: "포장 파트", icon: "📦", color: "#2563EB", soft: "#EAF1FE",
      intro: "용기 규격 · 기본 구성 · 포장 체크" },
    { id: "kitchen", label: "주방 파트", icon: "🍳", color: "#C2410C", soft: "#FDF0E7",
      intro: "정량표 · 레시피 · 전처리 · 위생" },
    { id: "common",  label: "공통",      icon: "🏢", color: "#0F766E", soft: "#E6F4F1",
      intro: "매장 정보 · 오픈/마감 · 응대 · 표시" }
  ]
};

/* 3개 파트 모두 비어 있습니다. 새 카드는 이 배열에 추가하세요. */
const SECTIONS = [];
