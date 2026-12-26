# model-lib

three.js 기반 3D 모델 뷰어 컴포넌트. tiles-explorer 등 상위 앱에서 소비(consumed-only)되며, 독립 dev 서버는 없습니다.

## 기능

- **glb / gltf** — GLTFLoader로 씬 전체 로드 (머티리얼·텍스처 포함)
- **stl** — STLLoader + 기본 MeshStandardMaterial 자동 적용
- **obj** — OBJLoader + 기본 MeshStandardMaterial 자동 적용
- **ply** — PLYLoader + 법선 자동 계산 + 기본 MeshStandardMaterial 자동 적용
- 모델 로드 후 바운딩박스 기준 **카메라 자동 맞춤(auto-fit)** — 모델이 뷰를 꽉 채움
- **OrbitControls** — 마우스 드래그 회전, 휠 줌, 우클릭 패닝
- **와이어프레임 토글** — 툴바 버튼으로 ON/OFF
- **자동 회전 토글** — 툴바 버튼으로 ON/OFF
- **뷰 초기화** 버튼 — 로드 직후 카메라 위치로 복귀
- **정점/삼각형 수** 표시 (타이틀바 또는 툴바)
- 로딩 중 스피너, 오류 메시지 오버레이
- ResizeObserver로 컨테이너 크기 변경 시 캔버스·카메라 즉시 반영
- inkgreen 테마 시스템(`--w-*` 토큰) — `data-theme="ink|graphite|light"` 지원
- GPU 메모리 누수 방지: 언마운트·파일 변경 시 geometry/material/texture/renderer 전량 dispose

## Props

```ts
interface ModelViewerProps {
  initialFile?: string;   // 절대 경로 (Tauri asset protocol으로 변환)
  theme?: "dark" | "light" | "ink" | "graphite";
  showTitleBar?: boolean; // 기본 true
  viewerMode?: boolean;   // true 시 타이틀바 숨김
}
```

## 지원 형식

| 확장자 | 로더 | 머티리얼 |
|--------|------|----------|
| .glb / .gltf | GLTFLoader | 원본 머티리얼 그대로 사용 |
| .stl | STLLoader | MeshStandardMaterial (기본색 적용) |
| .obj | OBJLoader | MeshStandardMaterial (기본색 적용) |
| .ply | PLYLoader | MeshStandardMaterial (기본색 적용) |

## 알려진 제한 (v1)

- DRACO 압축 glTF 및 KTX2 압축 텍스처는 지원하지 않음 (DRACOLoader / KTX2Loader 미포함)
- FBX 형식 미지원
- .obj의 .mtl 머티리얼 파일은 로드하지 않음 (MTLLoader 미포함)
- Tauri asset protocol(`convertFileSrc`)을 통해 파일을 로드하므로, 상위 앱의 `tauri.conf.json`에 `protocol-asset` 기능이 활성화되어 있어야 함

## 개발 포트

독립 dev 서버 없음. tiles-explorer 등 상위 앱에서 소비.
