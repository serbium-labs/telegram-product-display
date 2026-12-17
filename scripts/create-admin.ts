import 'dotenv/config';

import readline from 'node:readline';
import { stdin as input, stdout as output } from 'node:process';

import { z } from 'zod';

import {
  openMigratedDatabase,
  resolveDatabasePath,
} from '../server/db/database.js';
import { hashPassword } from '../server/auth/password-hasher.js';

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/u);
const passwordSchema = z.string().min(12).max(512);

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

const usernameResult = usernameSchema.safeParse(readOption('--username'));

if (!usernameResult.success) {
  throw new Error(
    'Use --username with 3-64 letters, digits, dot, underscore, or hyphen',
  );
}

function readHidden(prompt: string): Promise<string> {
  if (!input.isTTY) {
    const terminal = readline.createInterface({ input, output });
    return new Promise((resolve): void => {
      terminal.question(prompt, (answer: string): void => {
        terminal.close();
        resolve(answer);
      });
    });
  }

  return new Promise((resolve): void => {
    let value = '';
    const onData = (chunk: Buffer): void => {
      for (const character of chunk.toString()) {
        if (character === '\u0003') {
          input.setRawMode(false);
          input.removeListener('data', onData);
          output.write('\n');
          process.exit(130);
        }
        if (character === '\r' || character === '\n') {
          input.setRawMode(false);
          input.removeListener('data', onData);
          output.write('\n');
          resolve(value);
          continue;
        }
        if (character === '\u007f') {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

const password = await readHidden('Password: ');
const confirmation = await readHidden('Confirm password: ');

if (!passwordSchema.safeParse(password).success || password !== confirmation) {
  throw new Error('Password must be 12-512 characters and match confirmation');
}

const database = openMigratedDatabase(
  resolveDatabasePath(process.env.SQLITE_DATABASE_PATH),
);
try {
  const existing = database
    .prepare('SELECT id FROM admin_users WHERE username = ? COLLATE NOCASE')
    .get(usernameResult.data);

  if (existing !== undefined) {
    throw new Error('Administrator username already exists');
  }

  const now = Math.floor(Date.now() / 1_000);
  const passwordHash = await hashPassword(password);
  database
    .prepare(
      'INSERT INTO admin_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
    .run(usernameResult.data, passwordHash, now, now);
  console.info(`Administrator created: ${usernameResult.data}`);
} finally {
  database.close();
}
