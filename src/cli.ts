import os from 'node:os';
import { DEFAULT_PORT } from './protocol';
import { startServer } from './server/startServer';
import { runClient } from './client/app';
import { ask } from './client/inputLoop';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  if (command !== 'host' && command !== 'join') {
    printUsage();
    process.exitCode = 1;
    return;
  }

  const targetHost = command === 'join' ? args[1] : null;
  if (command === 'join' && (!targetHost || targetHost.startsWith('--'))) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  let port = DEFAULT_PORT;
  const rest = args.slice(command === 'join' ? 2 : 1);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--port') {
      const value = Number(rest[i + 1]);
      if (!Number.isInteger(value) || value <= 0) {
        console.error('--port must be a positive integer');
        process.exitCode = 1;
        return;
      }
      port = value;
      i++;
    } else {
      console.error(`Unknown argument: ${rest[i]}`);
      printUsage();
      process.exitCode = 1;
      return;
    }
  }

  const name = await promptForName();
  process.stdout.write('\n');

  if (command === 'host') {
    await startServer(port);
    await ask('\nPress Enter to open your own seat at the table...');
    await runClient(`ws://localhost:${port}`, name);
  } else {
    await runClient(`ws://${targetHost}:${port}`, name);
  }
}

function printUsage(): void {
  console.log('Usage:');
  console.log('  blind-chess host [--port 4444]');
  console.log('  blind-chess join <ip> [--port 4444]');
}

async function promptForName(): Promise<string> {
  const defaultName = os.userInfo().username || 'Player';
  const result = await ask(`Enter your name [${defaultName}]: `);
  const trimmed = result.trim();
  return (trimmed || defaultName).slice(0, 24);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
