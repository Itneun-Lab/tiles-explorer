const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

// tauri-plugin-dialog replaces window.alert with a call to its `message` command. Without that
// permission every alert in the app (failed move of a file in use, rename errors, shell command
// errors) was refused and showed nothing. The native tests replace alert with a spy, so they could
// not see it.
test('the dialog plugin that takes over window.alert may show its message box', () => {
  assert.match(read('src-tauri/src/lib.rs'), /tauri_plugin_dialog::init\(\)/);
  const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
  assert.ok(capability.permissions.includes('dialog:allow-message'), 'dialog:allow-message is granted');
  assert.ok(capability.windows.includes('main'), 'for the window the app and its document viewers use');
});
