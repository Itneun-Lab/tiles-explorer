Document viewer regression checks
================================

For shared-desktop or remote sessions, run `npm run test:browser` from the
repository root. It starts private hosts on dynamically allocated ports and a
fresh headless Edge profile, then checks explorer UI, tab resources and all five
document formats at zoom 0.85/1/1.25. It never launches the desktop app or sends
global input. See `docs/remote-safe-qa.md` for boundaries and results.

From `app/`, generate synthetic four-page PDF/DOCX/PPTX fixtures and start the isolated host:

```powershell
python tests/make-document-fixtures.py
node node_modules/vite/bin/vite.js --config tests/document-viewers.config.ts
```

Alternatively, from the repository root run `npm --prefix app run test:documents`.
The default `npm run verify` executes geometry and ViewPane unit regressions, but
does not launch this browser host or assert the real renderers automatically.

To run the automated browser cases, also start `npm --prefix app run test:tabs`,
launch Microsoft Edge with `--headless=new --remote-debugging-port=9228` and a
temporary `--user-data-dir`, then run `node app/tests/run-browser-regressions.mjs`
from the repository root. This checks all five document formats and the tab
resource lifecycle; both Vite hosts must already be running.

Open `http://127.0.0.1:5414/tests/document-viewers.html?kind=pdf&zoom=1`.
Supported kinds: `pdf`, `docx`, `pptx`, `hwp`, `hwpx`. HWP/HWPX fixtures are generated
in-browser using the installed WASM library. No user documents or Tauri process are required.
The host mounts the real React components and real document renderers in StrictMode;
only native asset URL conversion is replaced. A test hook replaces the file prop on
the same mounted component, matching standalone viewer usage.

With the browse CLI, execute:

```powershell
browse eval app/tests/document-viewers.browser.js
browse js 'window.documentRegression'
```

The eval path above assumes the repository root. Test each kind at UI zoom `0.85`, `1`,
and `1.25`. A passing run returns `{ kind, zoom, passed: true }`; failures identify
the operation and the displayed/visible page numbers.

Checks cover page fit, next/previous, wheel navigation, width/page fit transitions,
reapplying an unchanged fit scale, panel resize, rapid direction changes, and scrollbar
jumps to the first/last page. The assertions independently measure actual page visibility
and dimensions rather than trusting the toolbar state.

The suite also checks immediate navigation after fit, two consecutive next requests,
and replacement of a document with a delayed previous response. During the last check,
the fetch boundary deliberately ignores the old abort signal: after navigating the new
document to page 3, the old response is released and must not reset or append pages.

Generated documents and screenshots live in ignored `tests/.fixtures/`.

Keyboard checks also cover click-to-focus, Page Up/Down, repeated navigation,
first/last boundaries, editable input exclusion, modified keys, and events outside
of the viewer. Events are dispatched to real mounted viewer components.
