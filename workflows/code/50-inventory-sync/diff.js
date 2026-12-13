// Proxmox guests vs inventory; message only when the difference changes.
// @lib audit, toolresult
const inv = $('Config').first().json.inventory;
const d = inventoryDiff(inv, httpToResponse($input.first().json));
const msg = inventoryDiffMessage(d);
const key = JSON.stringify(d);
const prev = $('Load').first().json.value;
return [{ json: { state: { key }, message: prev && prev.key === key ? null : msg } }];
