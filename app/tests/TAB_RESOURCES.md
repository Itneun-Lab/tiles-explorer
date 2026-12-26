# 숨겨진 탭의 자원 수명 검증

저장소 루트에서 다음 명령으로 전용 서버를 실행한다.

```powershell
npm --prefix app run test:tabs
```

브라우저에서 `http://127.0.0.1:5415/tests/tab-resources.html`을 열고 `window.resourceRegression`의 결과를 확인한다. browse CLI 예:

```powershell
browse goto http://127.0.0.1:5415/tests/tab-resources.html
browse js 'window.resourceRegression'
```

실제 Grid와 tabResources 정책을 사용하며, 터미널·뷰어 컴포넌트만 마운트/언마운트를 기록하는 가벼운 컴포넌트로 대체한다. 기본 앱 제한은 최근 12개 탭이고, 이 테스트는 제한을 3으로 낮춰 20개 탭을 순회한다.

- 각 탭의 터미널이 한 번씩만 마운트되는지 확인한다.
- 숨겨진 터미널을 유지하면서 오래된 뷰어를 제거한다.
- 이전 탭을 다시 선택하면 뷰어를 재생성하고 터미널은 재생성하지 않는다.
- 탭을 닫으면 해당 터미널도 해제한다.

이 검사는 React 컴포넌트 수명을 검증한다. 실제 PTY 프로세스·스크롤백 및 네이티브 WebView의 메모리 사용량은 Tauri 앱에서 별도로 확인해야 한다. `npm run verify`에는 저장값 복원과 자원 정책 단위 테스트가 포함되며, 이 브라우저 검사는 별도 실행한다.
