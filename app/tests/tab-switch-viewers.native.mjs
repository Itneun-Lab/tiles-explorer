// Same check as tab-switch-stability, for the terminal and the document viewers.
process.env.TAB_SWITCH_SCOPE = 'viewers';
await import('./tab-switch-stability.native.mjs');
