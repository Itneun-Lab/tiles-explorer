# video-lib

Tauri v2 + React 기반 가벼운 비디오 플레이어 라이브러리. WebView2의 HTML5 `<video>`를 활용해 외부 의존 없이 컴팩트한 UI로 영상 재생.

---

## 주요 기능

| 기능 | 설명 |
|------|------|
| **HTML5 비디오** | 하드웨어 가속, 외부 의존 0 (변환기·FFmpeg 등 불필요) |
| **재생할 수 없는 형식** | WebView2가 못 여는 영상(AVI·MKV·WMV·FLV, 코덱 없는 HEVC 등)은 변환하지 않고 "재생할 수 없는 형식" 안내와 **기본 앱으로 열기** 버튼을 보여 줌 |
| **자동 숨김 컨트롤** | 재생 중 마우스 정지 2.5초 후 숨김 |
| **그리드 뷰** | 폴더 내 영상 카드 격자 (자동 썸네일) |
| **단일 플레이어 뷰** | 풀스크린, 시크바, 볼륨, 배속 |
| **PiP / 전체화면** | 네이티브 Picture-in-Picture |
| **배속** | 0.25x ~ 4x (8단계) |
| **이동 간격** | 하단에서 1·2·3·5·10·15·30·60초 선택, 기본 5초, 설정 저장 |
| **연속 탐색** | 최신 목표 위치로 요청 병합, 약 100ms 간격과 탐색 완료 상태에 따라 처리, 키를 놓으면 정확한 위치로 마무리 |
| **연속 재생** | 영상 끝나면 자동으로 다음 영상 |
| **다크 / 라이트 테마** | CSS 변수 기반 |

### 지원 포맷 (WebView2 네이티브)

- **MP4** (H.264, H.265\*, AV1\*)
- **WebM** (VP8, VP9)
- **OGG** (Theora)
- 시스템 코덱이 설치되어 있을 경우 추가 포맷 지원

`*` Windows 코덱 설치 필요

위 형식이 아닌 영상(AVI, MKV, WMV, FLV 등)이나 코덱이 없는 영상은 앱 안에서 변환하지 않는다. 영상 칸에 안내가 나오고, **기본 앱으로 열기**를 누르면 Windows 기본 앱이 연다. 목록 썸네일은 Windows 탐색기와 같은 셸 썸네일을 쓰므로 Windows가 그 형식의 썸네일을 만들 수 있어야 한다(없으면 아이콘).

---

## 기술 스택

- React 19, TypeScript
- Tauri v2 + asset protocol (`convertFileSrc`)
- 백엔드: Rust, 파일 시스템 스캔만 담당
- **포트**: 5177

---

## 공개 API

```tsx
import { VideoViewer } from 'video-lib';

<VideoViewer
  initialPath="C:/Users/me/Videos"
  theme="dark"
  showTitleBar={true}
/>
```

| Prop | 타입 | 기본값 | 설명 |
|------|------|--------|------|
| `initialPath` | `string` | — | 시작 디렉터리 |
| `theme` | `"dark" \| "light"` | `"dark"` | 초기 테마 |
| `showTitleBar` | `boolean` | `true` | 타이틀바 표시 여부 |

---

## 키보드 단축키

| 키 | 동작 |
|----|------|
| `Space` / `K` | 재생/일시정지 |
| `←` / `→` | 선택한 간격만큼 뒤로 / 앞으로 (기본 5초, 하단 이동 버튼에도 적용) |
| `J` / `L` | 10초 뒤로 / 앞으로 |
| `↑` / `↓` | 볼륨 +/- |
| `M` | 음소거 토글 |
| `F` | 전체화면 |
| `P` | Picture-in-Picture |
| `N` | 다음 영상 |
| `Esc` | 목록으로 (또는 전체화면 종료) |

---

## Tauri 커맨드

| 커맨드 | 파라미터 | 반환 | 설명 |
|--------|----------|------|------|
| `list_videos` | `dir: string` | `VideoEntry[]` | 디렉터리 내 영상 목록 |
| `open_with_default_app` | `path: string` | — | 파일을 Windows 기본 앱으로 열기(재생할 수 없는 형식의 안내 버튼) |

---

## 개발 실행

```bash
cd video-lib
npm install
npm run tauri dev
```
