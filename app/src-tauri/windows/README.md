# NSIS 업데이트 설치

`installer.nsi`는 현재 CLI와 같은 `tauri-cli-v2.11.2`의 [공식 템플릿](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.2/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi)을 사용한다(원본 라이선스: Apache-2.0 또는 MIT).

수정은 다섯 곳이다. 앞의 두 곳은 `PageReinstall`이다. 새 버전 설치 페이지를 처음 열 때 두 번째 항목(제거 없이 설치)을 선택하고, 키보드 포커스도 선택 항목에 맞춘다. 사용자가 선택한 항목, 같은 버전 복구 설치, 낮은 버전 안내(2.1.0부터 "제거하지 않기"는 꺼져 있다), MSI에서의 이전, 명시적인 삭제는 원본 동작을 유지한다. 자동 업데이트 서버나 플러그인을 추가한 것은 아니다.

세 번째는 `Section Install`의 이전 파일 정리다(2026-12-15). 이전 판이 설치 폴더에 넣은 FFmpeg 파일만 지운다: `$INSTDIR\ffmpeg.exe`와 `$INSTDIR\licenses\FFmpeg\` 안의 알려진 파일 4개(`COPYING.GPLv3.txt`, `COPYING.LGPLv3.txt`, `LICENSE.md.txt`, `README.txt`). `licenses\FFmpeg`와 `licenses` 폴더는 `RMDir`(재귀 아님)이라 비어 있을 때만 사라지고, 그 안에 다른 파일이 있으면 남는다. 지운 파일이 없으면 조용히 넘어가고, 사용 중이라 지우지 못한 파일은 남는다(새 판의 제거 프로그램은 이 파일들을 목록에 갖고 있지 않다).

네 번째는 게시자 변경 처리다(2026-12-16). 2.1.0부터 `bundle.publisher`가 `Itneun Lab`이라 이전 설치 경로를 적는 키가 `HKCU\Software\hcyoun\tiles-explorer`에서 `HKCU\Software\Itneun Lab\tiles-explorer`로 바뀌었다. `ReadPreviousInstallLocation`이 새 키가 없으면 옛 키를 읽고(설치 위치 초기값과 "설치하기 전에 제거하기"의 `_?=` 인수에 쓴다), 설치가 끝나면 옛 키를 지운다. 제거 정보 키(`Uninstall\tiles-explorer`)는 제품명이라 그대로다.

다섯 번째는 `Section EarlyChecks`의 낮은 버전 차단이다(2026-12-16, `allowDowngrades: false`). 원본은 `PageReinstall`이 만든 `$R0`을 쓰는데, 조용한 설치(`/S`)에서는 그 페이지가 실행되지 않는다. 그래서 제거 정보의 `DisplayVersion`과 직접 비교하고, 진행 창만 있는 설치(`/P`)에도 적용한다.

설치 위치·파일명·식별자는 유지한다. 현재 설치 파일은 `tiles-explorer.exe`, `uninstall.exe`, `LICENSE.txt`, `NOTICE.txt`, `THIRD-PARTY-LICENSES.txt`이며 같은 경로에 교체된다(`ffmpeg.exe`와 FFmpeg 라이선스 문서 `licenses\FFmpeg\*`는 2026-12-15에 빠졌다). 설치 화면의 라이선스는 `license.txt`(한국어 안내 + 저장소 `LICENSE` 원문)이고, 둘이 어긋나면 `scripts/tests/third-party-licenses.test.mjs`가 실패한다. 사용자 데이터 삭제는 명시적 삭제 과정의 별도 체크박스에만 남아 있다. 향후 설치 리소스를 제거하거나 이름을 바꾸면 그 **명시적인 이전 파일**만 정리하는 마이그레이션을 추가한다. 설치 폴더 전체나 사용자 데이터 경로를 재귀 삭제하지 않는다.

Tauri CLI를 올릴 때는 해당 버전의 원본 템플릿과 비교해서 이 다섯 수정만 다시 적용한다. 설치파일 컴파일 검증과 실제 구버전→신버전 설치 검증은 구분한다. 사용자 PC의 설치 앱을 덮어쓰는 시험은 자동으로 수행하지 않는다.
