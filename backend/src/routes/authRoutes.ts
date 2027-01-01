import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { authenticate, requireRole, signAuthToken } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { waitAndVerifyTransaction } from '../services/blockchain/blockchainService.js';
import { paramStr } from '../utils/params.js';

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const registerVerifierSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const createInstitutionSchema = z.object({
  name: z.string().min(2).max(160),
  code: z.string().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
  issuerWallet: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
});

const createIssuerUserSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  institutionId: z.string().min(1),
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const normalizedEmail = email.trim().toLowerCase();

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: { institution: true },
    });

    if (!user) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const validPassword = await bcrypt.compare(password, user.passwordHash);
    if (!validPassword) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const token = signAuthToken({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      walletAddress: user.walletAddress,
      institutionId: user.institutionId,
    });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        walletAddress: user.walletAddress,
        institutionId: user.institutionId,
        institution: user.institution,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Public registration is strictly limited to VERIFIER role (never ADMIN or ISSUER)
authRouter.post('/register', async (req, res, next) => {
  try {
    const body = registerVerifierSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(body.password, env.BCRYPT_SALT_ROUNDS);
    const user = await prisma.user.create({
      data: {
        name: body.name.trim(),
        email,
        passwordHash,
        role: 'VERIFIER',
      },
    });

    const token = signAuthToken({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      walletAddress: null,
      institutionId: null,
    });

    res.status(201).json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        walletAddress: null,
        institutionId: null,
        institution: null,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        walletAddress: true,
        institutionId: true,
        institution: true,
        createdAt: true,
      },
    });
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/institutions', authenticate, requireRole('ADMIN', 'ISSUER'), async (req, res, next) => {
  try {
    const where =
      req.user!.role === 'ISSUER'
        ? { id: req.user!.institutionId ?? '__none__' }
        : {};
    const institutions = await prisma.institution.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    res.json({ institutions });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/institutions', authenticate, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = createInstitutionSchema.parse(req.body);
    const issuerWallet = body.issuerWallet.toLowerCase();

    const existing = await prisma.institution.findFirst({
      where: { OR: [{ code: body.code }, { issuerWallet }] },
    });
    if (existing) {
      throw new AppError('Institution code or issuer wallet already exists', 409, 'DUPLICATE_INSTITUTION');
    }

    const institution = await prisma.institution.create({
      data: {
        name: body.name.trim(),
        code: body.code.trim(),
        issuerWallet,
        authorizationStatus: 'PENDING',
      },
    });

    res.status(201).json({ institution });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/institutions/:id/authorize', authenticate, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const { txHash } = z.object({ txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/) }).parse(req.body);
    const institution = await prisma.institution.findUnique({ where: { id: paramStr(req.params.id) } });
    if (!institution) {
      throw new AppError('Institution not found', 404, 'NOT_FOUND');
    }

    const verified = await waitAndVerifyTransaction(txHash, 'IssuerAuthorized', (args) => {
      if (String(args.issuer).toLowerCase() !== institution.issuerWallet.toLowerCase()) {
        throw new AppError('On-chain IssuerAuthorized wallet does not match institution wallet', 400, 'WALLET_MISMATCH');
      }
    });

    const updated = await prisma.$transaction(async (tx) => {
      const inst = await tx.institution.update({
        where: { id: institution.id },
        data: {
          authorizationStatus: 'AUTHORIZED',
          authorizedTxHash: verified.txHash,
        },
      });
      await tx.blockchainTransaction.create({
        data: {
          txHash: verified.txHash,
          txType: 'ISSUER_AUTHORIZATION',
          createdById: req.user!.id,
          fromAddress: verified.fromAddress,
          toAddress: verified.toAddress,
          network: env.ETHEREUM_NETWORK,
          chainId: env.CHAIN_ID,
          blockNumber: verified.blockNumber,
          gasUsed: verified.gasUsed,
          effectiveGasPrice: verified.effectiveGasPrice,
          status: 'CONFIRMED',
          parsedEvents: verified.parsedEvents as never,
          confirmedAt: new Date(),
        },
      });
      return inst;
    });

    res.json({ institution: updated, tx: verified });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/users/issuer', authenticate, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = createIssuerUserSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();

    const [existingUser, institution] = await Promise.all([
      prisma.user.findUnique({ where: { email } }),
      prisma.institution.findUnique({ where: { id: body.institutionId } }),
    ]);

    if (existingUser) {
      throw new AppError('User email already exists', 409, 'EMAIL_EXISTS');
    }
    if (!institution) {
      throw new AppError('Institution not found', 404, 'INSTITUTION_NOT_FOUND');
    }

    const passwordHash = await bcrypt.hash(body.password, env.BCRYPT_SALT_ROUNDS);
    const user = await prisma.user.create({
      data: {
        name: body.name.trim(),
        email,
        passwordHash,
        role: 'ISSUER',
        institutionId: institution.id,
        walletAddress: (body.walletAddress ?? institution.issuerWallet).toLowerCase(),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        walletAddress: true,
        institutionId: true,
      },
    });

    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});
