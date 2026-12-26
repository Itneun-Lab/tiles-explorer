# docx-lib

Word 문서(`.docx`, `.docm`, `.dotx`, `.dotm`)를 읽기 전용으로 보여 주는 뷰어 컴포넌트. `docx-preview`가 문서를 HTML로 그리고, 그 결과를 `src/layout.ts`가 Word의 모양에 가깝게 보정한다. 독립 실행 앱은 없고 `app/`(Tiles Explorer)에서 불러 쓴다.

```tsx
import DocxViewer from "docx-lib";
<DocxViewer initialFile="D:\\문서\\보고서.docx" theme="light" showTitleBar={false} viewerMode />
```

## 기능

- 쪽 단위 표시: 쪽 번호 입력, 이전/다음(Page Up/Down), 너비 맞춤, 페이지 맞춤(휠로 한 쪽씩), 확대/축소(Ctrl+휠).
- 쪽 나눔: Word가 저장해 둔 쪽 위치를 쓰고, 그 정보가 없거나 쪽이 종이보다 길면 뷰어가 직접 나눈다. 문단은 줄 단위로, 표는 행 단위로 나누고, 제목은 다음 문단과 함께 넘긴다.
- 줄 높이: Word의 줄 높이(글꼴 고유 높이, 한글 글꼴은 1.3배)를 그대로 계산한다. 맑은 고딕 한 줄 = 글자 크기의 1.725배.
- 머리글/바닥글의 쪽 번호(PAGE, NUMPAGES)를 쪽마다 채운다. 짝수 쪽 전용 머리글/바닥글은 문서가 그렇게 설정한 경우에만 쓴다.
- 목록처럼 "같은 스타일의 단락 사이에 공백 삽입 안 함"이 켜진 문단 사이의 간격을 없앤다.
- 탭 위치(오른쪽 맞춤, 점선 채움)를 반영한다.
- 글꼴: Word처럼 한글·한자는 동아시아 글꼴, 영문·숫자는 영문 글꼴로 그린다. 브라우저 엔진이 이름으로 찾지 못하는 글꼴(HY신명조, HY중고딕 등)을 연결하고, 없는 글꼴은 같은 계열(명조→바탕, 고딕→맑은 고딕)로 대체한다. 장평은 글자 간격으로 맞춘다.
- 구역: 새 쪽에서 시작하는 구역, 이어받는 머리글/바닥글, 첫 쪽 전용 머리글, 구역별 쪽 번호 형식(로마 숫자 등)과 시작 번호.
- 문단 번호를 Word 방식으로 직접 계산한다(`src/numbering.ts`): 여러 쪽에 걸친 다단계 번호, 이어지는 목록, 숨김 문단.
- 표가 쪽을 넘어가면 머리글 행을 다시 보여 준다. 줄 격자(문서 격자)를 반영한다.
- 패널이 쪽보다 좁으면 너비 맞춤으로 열리고, 100%에서는 가로 스크롤로 쪽 전체를 볼 수 있다.
- 앱의 화면 배율이나 숨겨진 탭에서 열린 경우에도 같은 결과가 나온다(보이게 된 뒤에 배치).

## 알려진 한계

`docx-preview`가 지원하지 않아 Word와 다르게 보이는 것들:

- 떠 있는 그림(글 옆에 배치)은 지정한 위치가 아니라 왼쪽이나 오른쪽 끝에 붙는다. 도형, 글상자, 워드아트, 차트, SmartArt는 빠지거나 단순한 글로 나온다.
- 각주는 쪽 아래가 아니라 그 쪽 내용의 끝에 모인다. 뷰어가 직접 나눈 쪽에서는 마지막 쪽에 모인다.
- 다단(2단 이상) 구역은 쪽 사이에서 나뉘지 않고 통째로 다음 쪽으로 넘어간다.
- 구형 필드 표기(`fldSimple`)로 넣은 쪽 번호는 표시되지 않는다. 필드(문서 속성, 목차의 쪽 번호)는 저장된 값으로 보여 준다.
- EMF/WMF 그림은 앱(Tiles Explorer)이 Windows 기능으로 PNG로 바꿔 줄 때만 보인다. 앱 밖에서는 빈 자리로 나온다.
- 문자 격자, 문자 간격 맞춤 같은 세부 조판은 반영하지 않아 쪽 끝 위치가 Word와 몇 줄 다를 수 있다. 쪽이 종이보다 5% 이내로 길면 나누지 않고 그대로 둔다.
- `.doc`, `.rtf`, `.odt`는 읽지 못한다(앱에서는 "시스템 앱으로 열기" 안내가 나온다).
- 모든 쪽을 한 번에 그려서, 글이 아주 많으면 여는 동안 멈춘다. 본문(`word/document.xml`)이 5MB를 넘으면 그리기 전에 "열기 / 시스템 앱으로 열기"를 묻는다(`library/document-view/largeDocument.ts`, 근거는 `docs/v2-upgrade.md` 2026-12-11 측정). "시스템 앱으로 열기"는 `onOpenExternal`을 넘긴 경우에만 보인다.

## 구조

- `src/components/DocxViewer.tsx`: 불러오기, 도구 줄, 맞춤/이동. 공용 쪽 이동 로직은 `library/document-view/`.
- `src/layout.ts`: 그리기 전 문서 모델 손질(`prepareModel`), 줄 높이(`fixLineHeights`), 쪽 나눔(`paginate`), 쪽 번호(`fillPageNumbers`), 탭 위치 계산 시점 제어(`captureTabStops`), 배율과 무관한 측정(`withNeutralZoom`).
- `src/numbering.ts`: 문단 번호 계산.
- `src/metafile.ts`: EMF/WMF 그림을 앱의 `metafile_to_png` 명령으로 바꿔 끼움.
- `prepareModel`, `patchParser`, `captureTabStops`는 `docx-preview` 0.3.x의 내부 구조(문서 모델, `refreshTabStops`)에 기대므로, 라이브러리를 올릴 때 `app/tests/docx-layout.qa.mjs`로 확인한다.

## 시험

- `BROWSER_QA_FILTER=docx node scripts/test-browser.mjs`: 쪽 이동/맞춤 회귀와 배치 시험(`docx layout`).
- 시험 문서는 `app/tests/make-document-fixtures.py`가 만든다(`pages.docx`, `flow.docx`).
- Word와 나란히 비교할 때는 `app/tests/document-audit.html?kind=docx&file=…`에 문서를 띄운다.
