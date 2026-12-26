# font-lib

Tauri v2 + React 기반 시스템 폰트 미리보기 라이브러리. Windows GDI로 설치된 폰트 열거, 가상화 목록.

## 기능
- **모든 시스템 폰트 열거** — Windows GDI `EnumFontFamiliesExW` 사용
- **샘플 텍스트** — 한글/영문 프리셋 + 직접 입력
- **크기 조절** — 8–120px
- **검색** — 폰트명 필터
- **가상화 목록** — 수백 개 폰트도 부드럽게
- **다크 / 라이트 테마**

## API
```tsx
import { FontBrowser } from 'font-lib';
<FontBrowser />
```

**포트**: 5185
