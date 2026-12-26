# sqlite-lib

Tauri v2 + React + sql.js 기반 SQLite 데이터베이스 읽기 전용 뷰어 라이브러리.

## 기능

- **sql.js (WebAssembly)** — 순수 브라우저 환경에서 SQLite 파일 파싱 (Node.js / Rust 불필요)
- **테이블·뷰 목록** — `sqlite_master`에서 테이블 및 뷰를 자동 열거, 행 수 표시
- **가상화 그리드** — `@tanstack/react-virtual` 행·열 동시 가상화로 대용량 테이블도 빠르게 렌더링
- **컬럼 타입 표시** — `PRAGMA table_info` 기반으로 헤더에 컬럼명 + 타입 2줄 표시
- **NULL 구분** — NULL 셀은 이탤릭 `NULL` + 흐린 색으로 구분 렌더링
- **SQL 쿼리 바** — 임의 SELECT 쿼리 입력 후 Ctrl+Enter 또는 실행 버튼으로 즉시 결과 확인
- **열 너비 자동 조정** — 샘플 400행 기준 컨텐츠 최대 길이로 너비 자동 계산
- **inkgreen 테마** — `data-theme="ink|graphite|light"` 지원 (`--w-*` 토큰 기반)
- **읽기 전용** — 쓰기·수정 불가, 안전한 브라우징 전용

## 지원 확장자

`.db` / `.sqlite` / `.sqlite3`

## 읽기 전용 안내

sql.js는 파일을 ArrayBuffer로 읽어 메모리 내 DB를 생성합니다. 원본 파일에 대한 쓰기 작업은 일절 수행하지 않습니다.

## API

```tsx
import { SqliteViewer } from 'sqlite-lib';
import 'sqlite-lib/styles.css';

<SqliteViewer
  initialFile="C:/Users/user/data.sqlite"
  theme="ink"
  showTitleBar={true}
  viewerMode={false}
/>
```

## 알려진 제한

- **BLOB 컬럼**: 원시 바이너리는 `<BLOB NB>` 형태로 표시 (렌더링 불가)
- **wasm 파일 경로**: `sql-wasm.wasm`은 타일즈 앱의 `/sqlite/sql-wasm.wasm` 경로에서 로드. 단독 dev 서버 없음 — tiles-explorer를 통해 소비됨
- **대용량 DB**: sql.js는 파일 전체를 메모리에 로드하므로 수백 MB DB는 브라우저 메모리 제약을 받을 수 있음
- **암호화**: SQLCipher 등 암호화 DB는 지원하지 않음

## 소비 방식

tiles-explorer (별도 Tauri 앱)에서 import하여 사용. 독립 dev 서버(포트)는 없음.
