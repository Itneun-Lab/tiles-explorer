const fs=require('node:fs');
const path=require('node:path');

// The public release leaves out the standalone libs the app does not use.
// Tests that read their sources pass this as the node:test `skip` option.
exports.withoutLib=name=>fs.existsSync(path.resolve(__dirname,'../../../library',name))?false:`library/${name} is not in this checkout`;
