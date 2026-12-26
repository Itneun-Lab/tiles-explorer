# photo-lib

Tauri v2 + React 기반 고속 이미지 뷰어 라이브러리. GIF 포함 주요 이미지 포맷을 지원하며, 그리드/단일 뷰 전환, 줌/팬, 슬라이드쇼 기능을 제공.

---

## 주요 기능

| 기능 | 설명 |
|------|------|
| **그리드 뷰** | 가상화 썸네일 격자 (@tanstack/react-virtual) |
| **단일 뷰** | 마우스 휠 줌, 드래그 팬, 더블클릭 리셋 |
| **GIF 지원** | 네이티브 애니메이션 + 일시정지/재생/재시작 |
| **HEIC/HEIF 지원** | `heic2any` (libheif WASM, 완전 오프라인) — 디코드 캐시, 그리드/필름스트립 지연 디코딩 |
| **필름스트립** | 단일 뷰 하단 가로 썸네일 탐색 |
| **슬라이드쇼** | 3초 간격 자동 넘김 |
| **폴더/파일 열기** | Tauri dialog API |
| **asset protocol** | 로컬 파일 직접 `<img>` 렌더 (base64 변환 없음, 최고 성능) |
| **다크 / 라이트 테마** | CSS 변수 기반 |
| **정렬** | 이름 / 수정일 오름차순·내림차순 |
| **재귀 검색** | `list_images_recursive` 커맨드 (최대 깊이 6) |

### 지원 포맷

`jpg`, `jpeg`, `png`, `gif`, `webp`, `bmp`, `tiff`, `tif`, `ico`, `avif`, `svg`, `heic`, `heif`

> **HEIC/HEIF**: WebView2(Chromium)가 직접 디코딩할 수 없어 `heic2any` (libheif → WASM, 완전 오프라인 번들) 로 JPEG 변환 후 표시합니다. 첫 로드 시 디코딩 시간이 발생하며, 이후 동일 파일은 캐시에서 즉시 표시됩니다.

---

## 기술 스택

- **프론트엔드**: React 19, TypeScript, `@tanstack/react-virtual`, Tauri asset protocol
- **백엔드**: Rust, `walkdir`, Tauri v2 (`tauri-plugin-dialog`)
- **포트**: 5175 (개발 서버)

---

## 프로젝트 구조

```
photo-lib/
├── src/
│   ├── index.ts                    # 라이브러리 공개 API
│   ├── types.ts                    # ImageEntry, ViewMode, SortBy, Theme
│   ├── photo.css                   # CSS 변수 테마 + 전체 스타일
│   └── components/
│       ├── TitleBar.tsx            # 커스텀 타이틀바
│       ├── PhotoViewer.tsx         # 메인 컨테이너
│       ├── PhotoGrid.tsx           # 가상화 썸네일 그리드
│       └── PhotoDisplay.tsx        # 단일 이미지 뷰어 + 필름스트립
└── src-tauri/src/
    └── lib.rs                      # 이미지 목록 + 메타데이터
```

---

## 공개 API

### `<PhotoViewer>`

```tsx
import { PhotoViewer } from 'photo-lib';

<PhotoViewer
  initialPath="C:/Users/myname/Pictures"  // 시작 폴더 (선택)
  theme="dark"                             // "dark" | "light"
  showTitleBar={true}                      // 타이틀바 표시 여부
/>
```

| Prop | 타입 | 기본값 | 설명 |
|------|------|--------|------|
| `initialPath` | `string` | — | 시작 디렉터리 |
| `theme` | `"dark" \| "light"` | `"dark"` | 초기 테마 |
| `showTitleBar` | `boolean` | `true` | 타이틀바 표시 여부 |

### 타입

```typescript
interface ImageEntry {
  path: string;
  name: string;
  size: number;       // bytes
  modifiedMs: number; // Unix ms
  width: number | null;
  height: number | null;
  isGif: boolean;
}

type ViewMode = "grid" | "single";
type SortBy  = "name" | "size" | "modified";
type Theme   = "dark" | "light";
```

---

## Tauri 커맨드

| 커맨드 | 파라미터 | 반환 | 설명 |
|--------|----------|------|------|
| `list_images` | `dir: string` | `ImageEntry[]` | 디렉터리 내 이미지 목록 (비재귀) |
| `list_images_from_file` | `filePath: string` | `ImageEntry[]` | 파일 기준 같은 폴더 이미지 목록 |
| `list_images_recursive` | `dir: string, max: usize` | `ImageEntry[]` | 재귀 검색 (최대 깊이 6) |

---

## 키보드 단축키

| 단축키 | 동작 |
|--------|------|
| `←` / `→` | 이전 / 다음 이미지 (단일 뷰) |
| `↑` / `↓` | 이전 / 다음 행 이동 (그리드 뷰) |
| `Enter` | 선택 이미지 단일 뷰로 열기 |
| 마우스 휠 | 줌 인/아웃 (단일 뷰) |
| 드래그 | 이미지 팬 (단일 뷰) |
| 더블클릭 | 줌/위치 초기화 |
| `+` / `-` | 줌 인/아웃 |
| `0` | 줌 100% 리셋 |
| `Space` | GIF 일시정지/재생 |

---

## 개발 실행

```bash
cd photo-lib
npm install
npm run tauri dev
```

---

## asset protocol 설정

`tauri.conf.json`의 `assetProtocol.enable: true` 및 `scope: ["**"]`이 설정되어 있어 로컬 파일 경로를 `convertFileSrc(path)`로 변환해 `<img src>` 에 직접 사용합니다. 별도 capability 권한은 불필요합니다.
