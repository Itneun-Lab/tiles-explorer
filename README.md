# tiles explorer

한 창을 여러 칸으로 나눠 폴더 탐색, 문서·미디어 미리보기, 터미널을 함께 띄우고 작업 공간 탭으로 묶어 두는 Windows 파일 탐색기입니다.

## 설치

[릴리스](https://github.com/Itneun-Lab/tiles-explorer/releases)에서 `tiles-explorer_<버전>_x64-setup.exe`를 내려받아 실행하고, 라이선스(Apache 2.0)에 동의한 뒤 설치합니다.

- Windows 11 x64에서 시험했습니다. Windows 10은 아직 확인하지 않았습니다.
- 관리자 권한 없이 사용자 폴더(`%LOCALAPPDATA%\tiles-explorer`)에 설치합니다.
- Microsoft Edge WebView2 런타임이 들어 있어 인터넷 없이 설치할 수 있습니다. 그래서 설치 파일이 큽니다. 이미 있는 PC에서는 건너뜁니다.

### "Windows의 PC 보호" 화면이 뜰 때

설치 파일에 아직 코드 서명이 없어 SmartScreen 경고가 뜰 수 있습니다. 위 릴리스 페이지에서 받은 파일인지 확인한 뒤 **추가 정보 → 실행**을 누르세요. 파일이 온전한지는 함께 올린 `.sha256` 파일의 값과 비교해 확인할 수 있습니다.

```powershell
Get-FileHash .\tiles-explorer_<버전>_x64-setup.exe -Algorithm SHA256
```

### 업데이트와 제거

새 버전이 나오면 제목 표시줄 아래에 알림이 뜹니다. 앱은 하루에 한 번 최신 릴리스를 확인하고, 새 버전이 있으면 업데이트용 설치 파일(`-update.exe`, 약 11 MiB)을 미리 받아 `.sha256` 값과 맞는지 확인해 둡니다. 쓰는 동안에는 설치하지 않습니다. 알림의 **지금 업데이트**를 누르거나 다음에 앱을 시작할 때 앱을 닫고 설치한 뒤 다시 엽니다. 관리자 권한으로 실행한 앱도 같은 때에 설치하지만, 설치 자체는 항상 일반 권한으로 합니다. 관리자 앱이 탐색기를 통해 일반 권한 사본을 띄워 설치를 넘기고, 설치가 끝나면 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인이 한 번 더 뜹니다). 사용자 계정 컨트롤을 끈 PC에서는 관리자 권한으로 설치합니다. 설치 프로그램이 실패하면 이전 버전의 파일로 되돌립니다. 설치 도중 PC가 꺼지는 등으로 앱이 열리지 않게 되면 릴리스 페이지에서 새 버전의 설치 파일을 받아 다시 실행하세요. 설정은 그대로 남습니다. 자동 확인은 **설정 › 일반 › 업데이트**에서 끌 수 있습니다.

새 버전의 설치 파일을 직접 실행해도 설정을 유지한 채 바뀝니다. 설치된 것보다 낮은 버전은 먼저 제거해야 설치할 수 있습니다. 제거는 Windows **설정 > 앱 > 설치된 앱**에서 합니다. 설정까지 지우려면 제거 화면에서 **애플리케이션 데이터 삭제하기**를 선택하세요.

## 기능

- **분할 작업 공간** — 탭마다 칸을 나눠 폴더, 터미널, 뷰어를 둡니다. 앱을 다시 켜면 배치가 그대로 돌아옵니다.
- **연결된 미리보기** — 폴더 칸에서 고른 파일을 옆 칸에서 바로 봅니다. 폴더 칸 제목줄의 `⋮` → **선택 파일 미리보기 연결…**에서 볼 칸을 고릅니다.
- **여러 형식 보기** — PDF, Word, PowerPoint, Excel, 한글(보기), 마크다운, HTML, JSON·YAML·TOML, SQLite, 글꼴, 3D 모델, 사진, 영상, 음악, 압축 파일.
- **내장 터미널** — 명령 프롬프트와 PowerShell, Claude Code·Codex 같은 AI CLI를 칸 안에서 실행합니다. AI CLI는 따로 설치해야 하며 계정과 요금은 각 서비스를 따릅니다.

명령 검색은 `Ctrl+Shift+P`, 도움말은 제목 표시줄의 `?`입니다.

## 알아 둘 점

- 앱을 완전히 종료하거나 업데이트하면 열린 터미널 세션은 끊기고 복원되지 않습니다.
- 닫기(✕)를 누르면 기본으로 트레이에 남습니다. 완전히 끄려면 트레이 메뉴에서 종료하세요.
- WebView2가 재생하지 못하는 영상(AVI·WMV 등)은 **기본 앱으로 열기**로 봅니다.
- 영상과 HEIC 등의 썸네일은 Windows가 만드는 그림을 씁니다. Windows에 그 형식의 처리기가 없으면 아이콘이 보입니다.

## 데이터 처리

파일은 PC 안에서만 읽고 쓰며, 앱이 스스로 업로드하거나 통계를 보내지 않습니다. 업데이트를 확인할 때는 네트워크를 씁니다. 로그인 없이 GitHub API의 최신 릴리스 정보를 하루 한 번 읽고(앱 버전만 담긴 `User-Agent`), 새 버전이 있을 때 그 설치 파일을 받습니다. 받은 파일과 기록은 `%LOCALAPPDATA%\com.hcyoun.tiles-explorer\updates`에 둡니다. 설정과 진단 기록은 `%LOCALAPPDATA%\com.hcyoun.tiles-explorer`에, 썸네일 캐시는 `%TEMP%\tiles-explorer-thumbs`에 저장합니다. HTML 미리보기는 문서에 적힌 외부 주소를 불러올 수 있고, 터미널에서 실행한 프로그램은 각자 네트워크를 씁니다.

## 빌드

Windows, Node.js 24, Rust, Visual Studio C++ 빌드 도구가 필요합니다.

```powershell
npm run setup                     # 의존성 설치
npm --prefix app run tauri dev    # 개발 실행
npm run verify                    # 시험과 빌드 확인
node scripts/release.mjs --version <버전> --no-open   # 설치 파일과 .sha256을 release/에 생성
```

의존성을 바꿨다면 `npm run licenses`로 제3자 고지를 다시 만듭니다. 설치 파일 빌드는 고지가 맞지 않으면 멈춥니다.

## 개발 방식

이 프로젝트는 AI 코딩 도우미 [Claude](https://www.anthropic.com/claude)(Claude Code)와 Codex로 개발했습니다.

## 라이선스

[Apache License 2.0](LICENSE)을 따릅니다. 재배포할 때는 [NOTICE](NOTICE)와 [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt)도 함께 포함해 주세요.

Copyright 2026 Itneun Lab
