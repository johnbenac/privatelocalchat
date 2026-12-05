// Run the room resident endpoint for the direct private room (docs/ROOM-RESIDENT.md):
//   node scripts/room-resident.mjs /path/to/private/resident.json [port]
// The file is the operator's (parseResidentConfig); a relay token is read from the environment variable it names, never from the file.
import { readFileSync } from 'node:fs';
import { parseResidentConfig } from './room-resident/resident.mjs';
import { startResidentTurnEndpoint } from './room-resident/turn-endpoint.mjs';

const [file, port = '0'] = process.argv.slice(2);
if (!file) { console.error('usage: node scripts/room-resident.mjs RESIDENT.json [PORT]'); process.exit(2); }
const checked = parseResidentConfig(JSON.parse(readFileSync(file, 'utf8')));
if (!checked.ok) { console.error(checked.problem); process.exit(2); }
const endpoint = await startResidentTurnEndpoint(checked.config, { port: Number(port) });
console.log(JSON.stringify({ ev: 'ready', endpoint: endpoint.url, id: checked.config.id, label: checked.config.label }));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => endpoint.close().then(() => process.exit(0)));
