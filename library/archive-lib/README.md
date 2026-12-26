# archive-lib

Tauri v2 + React 기반 ZIP 압축 파일 뷰어. Rust `zip` 크레이트로 항목 나열 + 전체 추출.

## 기능
- **ZIP / JAR 지원** — Rust `zip` 크레이트 (압축 알고리즘: Stored, Deflate, Bzip2, Lzma 등)
- **항목 목록** — 이름/원본 크기/압축 크기/비율/수정일
- **정렬** — 모든 컬럼 정렬 가능
- **전체 추출** — 대상 폴더 선택해서 일괄 압축 해제
- **압축률 통계** — 하단 상태바
- **다크/라이트 테마**

- **`ArchiveFileViewer`(뷰어 패널용)** — ZIP 계열은 Rust `list_archive` 명령이 파일 끝의 목록(중앙 디렉터리)만 읽어서 보여 줌. 크기와 상관없이 빠르고(1 GiB ZIP 약 30 ms), 내용은 웹 화면으로 넘어가지 않음. UTF-8 표시가 없는 이름은 CP949로 읽음, 암호·Deflate64 항목도 목록에 나옴. 7z·RAR·TAR 등은 libarchive.js(WASM)로 읽음.

## API
```tsx
import { ArchiveViewer } from 'archive-lib';
<ArchiveViewer initialFile="C:/files.zip" />
```

`ArchiveFileViewer`를 쓰는 앱은 Rust 쪽에 `archive_lib_lib::commands::list_archive`를 등록해야 함.

**포트**: 5179

## 제한
- 현재 ZIP만 지원 (7z, RAR 미지원)
- 개별 파일 추출은 미지원 (전체 추출만)
- `ArchiveFileViewer`에서 ZIP이 아닌 형식(7z·RAR·TAR·gz 등)은 파일 전체를 메모리에 올려야 해서 200 MB까지만 엶. 더 크면 안내 문구가 보이고, 앱이 `onOpenExternal`을 넘기면 "시스템 앱으로 열기" 버튼도 함께 보임(한도는 측정값이 아닌 보수적인 값).
