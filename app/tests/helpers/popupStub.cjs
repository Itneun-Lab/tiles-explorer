// Stand-in for components/usePopup in component fixtures that have no DOM: records the options a
// component passes (the real behavior is covered in popup.test.cjs).
exports.popupStub = (log = []) => ({
  usePopup: options => { log.push(options); return { onKeyDown(event) { event.stopPropagation?.(); } }; },
});
