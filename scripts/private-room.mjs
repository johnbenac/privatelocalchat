import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { startPrivateRoom } from './private-room/host.mjs';

try {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const room = await startPrivateRoom({ ...config, platformRoot: process.env.PLC_ROOM_PLATFORM });
  console.log('Private room: ' + room.url);
  const commands = createInterface({ input: process.stdin });
  const stop = () => commands.close();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    for await (const line of commands) {
      const [action, ...args] = (line.match(/\S+/g) || []);
      try {
        if (action === 'invite') {
          const [holder, output, ...label] = args;
          if (!holder || !output || !label.length) throw new Error('invite HOLDER OUTPUT NAME');
          const grant = await room.invite(label.join(' '), holder);
          writeFileSync(output, JSON.stringify(grant), { mode: 0o600, flag: 'wx' });
          console.log('Invitation written. Participant ID: ' + grant.invitation.body.id);
        } else if (action === 'revoke') {
          console.log(await room.revoke(args[0]) ? 'Participant revoked.' : 'No matching participant.');
        } else if (action === 'revoke-media') {
          console.log(room.revokeMedia(args[0]) ? 'Audio access revoked.' : 'No matching audio participant.');
        } else if (action === 'quit') {
          break;
        } else {
          console.log('Commands: invite HOLDER OUTPUT NAME, revoke PARTICIPANT_ID, revoke-media PARTICIPANT_ID, quit');
        }
      } catch {
        console.error('Command failed. Check its arguments, permissions, and output path.');
      }
    }
  } finally {
    await room.close();
  }
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid room configuration.' : 'Could not start the private room.');
  process.exitCode = 1;
}
