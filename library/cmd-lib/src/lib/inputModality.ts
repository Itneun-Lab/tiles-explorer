/**
 * 마지막 입력이 포인터였는지 키보드였는지 — Chromium 이 :focus-visible 을 정하는 방식과 같다(포인터 누름 → 포인터,
 * 키 누름 → 키보드). 스크립트가 포커스를 줄 때 이를 보고 focusVisible:false 를 붙일지 정한다: 마우스 때문이면 붙이고,
 * Tab 으로 들어온 키보드 사용자에게는 포커스 표시를 그대로 둔다(커밋 662471f 의 후속 — 무조건 false 는 키보드 사용자의
 * 포커스 표시를 가린다).
 *
 * 처음에는 키보드로 본다 — Chromium 도 마우스 포커스가 한 번도 없으면 그렇게 보며, 포인터 누름은 포커스 이벤트보다
 * 먼저 오므로(pointerdown → mousedown → focus) 클릭이 주는 포커스는 항상 포인터로 읽힌다.
 */
export type ModalityTarget = Pick<Window, "addEventListener" | "removeEventListener">;

export interface InputModality {
  isPointer(): boolean;
  dispose(): void;
}

export function createInputModality(target: ModalityTarget): InputModality {
  let pointer = false;
  const onPointer = (): void => { pointer = true; };
  const onKey = (): void => { pointer = false; };
  target.addEventListener("pointerdown", onPointer, true);
  target.addEventListener("keydown", onKey, true);
  return {
    isPointer: () => pointer,
    dispose: () => {
      target.removeEventListener("pointerdown", onPointer, true);
      target.removeEventListener("keydown", onKey, true);
    },
  };
}

let shared: InputModality | null = null;

/** 터미널이 처음 마운트될 때 한 번 건다(창 하나에 리스너 한 쌍, 닫지 않는다). */
export function trackInputModality(): void {
  if (!shared && typeof window !== "undefined") shared = createInputModality(window);
}

/** 지금 포커스가 포인터에서 왔다고 볼지. 추적 전이면 false(키보드). */
export function lastInputWasPointer(): boolean {
  return shared?.isPointer() ?? false;
}
