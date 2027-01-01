import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    const name =
      process.env.ADMIN_NAME ||
      (await rl.question('Administrator Full Name: ')).trim();
    const email =
      process.env.ADMIN_EMAIL ||
      (await rl.question('Administrator Email: ')).trim().toLowerCase();
    const password =
      process.env.ADMIN_PASSWORD ||
      (await rl.question('Administrator Password (min 8 chars): ')).trim();
    const walletRaw =
      process.env.ADMIN_WALLET ||
      (await rl.question('Admin Ethereum Wallet Address (optional, 0x...): ')).trim();

    if (!name || !email || password.length < 8) {
      throw new Error('Name, valid email, and password (>= 8 chars) are required.');
    }

    const walletAddress = walletRaw ? walletRaw.toLowerCase() : null;
    if (walletAddress && !/^0x[a-f0-9]{40}$/.test(walletAddress)) {
      throw new Error('Invalid Ethereum wallet address format.');
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new Error(`A user with email ${email} already exists.`);
    }

    const passwordHash = await bcrypt.hash(password, env.BCRYPT_SALT_ROUNDS);
    const admin = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: 'ADMIN',
        walletAddress,
      },
    });

    console.log(`Initial Administrator created successfully: ${admin.email} (id=${admin.id})`);
  } finally {
    rl.close();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Failed to create admin:', err.message);
  process.exit(1);
});
