import fs from 'fs';

const file = fs.readFileSync('server/dvkMath.ts', 'utf8');

const regex = /export function applyPostGateAuditToItem[\s\S]*?refusalReasons,\n    \},\n  \};\n\}/;

let match = file.match(regex);
if (match) {
  console.log("Found applyPostGateAuditToItem, length:", match[0].length);
} else {
  console.log("Not found");
}
