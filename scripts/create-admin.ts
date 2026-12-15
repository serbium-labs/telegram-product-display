import 'dotenv/config';

import readline from 'node:readline/promises';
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

const terminal = readline.createInterface({ input, output });
const password = await terminal.question('Password: ', { hideEchoBack: true });
const confirmation = await terminal.question('Confirm password: ', {
  hideEchoBack: true,
});
terminal.close();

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
