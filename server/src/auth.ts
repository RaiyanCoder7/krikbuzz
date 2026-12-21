import bcrypt from 'bcryptjs';
import { NextFunction, Request, Response, Router } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config';
import { pool } from './db';
import type { AuthUser, Role } from './types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(userId: number): string {
  // Role is deliberately NOT in the token: requireAuth reloads the user, so a role
  // change (or deletion) takes effect immediately instead of when the token expires.
  return jwt.sign({ sub: String(userId) }, config.jwtSecret, { expiresIn: config.jwtExpiresIn } as jwt.SignOptions);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function publicUser(r: any): AuthUser {
  return { id: r.id, email: r.email, name: r.name, role: r.role };
}

export const authRouter = Router();

authRouter.post('/signup', async (req, res, next) => {
  try {
    const { email, password, name } = req.body ?? {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()))
      return res.status(400).json({ error: 'A valid email is required' });
    if (typeof password !== 'string' || password.length < 8)
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 50)
      return res.status(400).json({ error: 'Name is required (max 50 characters)' });

    const hash = await bcrypt.hash(password, 10);
    try {
      // role is never read from the request body: signup always creates a fan.
      const r = await pool.query(
        `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'fan')
         RETURNING id, email, name, role`,
        [email.trim().toLowerCase(), hash, name.trim()],
      );
      const user = publicUser(r.rows[0]);
      return res.status(201).json({ token: signToken(user.id), user });
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  } catch (e) {
    next(e);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string')
      return res.status(400).json({ error: 'Email and password are required' });
    const r = await pool.query('SELECT * FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    const row = r.rows[0];
    // Same message for unknown email and wrong password, so emails can't be enumerated.
    const ok = row && (await bcrypt.compare(password, row.password_hash));
    if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
    const user = publicUser(row);
    return res.json({ token: signToken(user.id), user });
  } catch (e) {
    next(e);
  }
});

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return res.status(401).json({ error: 'Missing bearer token' });
    let sub: string;
    try {
      sub = (jwt.verify(token, config.jwtSecret) as jwt.JwtPayload).sub as string;
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const r = await pool.query('SELECT id, email, name, role FROM users WHERE id = $1', [Number(sub)]);
    if (!r.rowCount) return res.status(401).json({ error: 'User no longer exists' });
    req.user = publicUser(r.rows[0]);
    next();
  } catch (e) {
    next(e);
  }
}

export function requireRole(role: Role) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    if (req.user.role !== role) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

/** Creates or promotes the admin from env vars. The only way to become admin. */
export async function seedAdmin(): Promise<void> {
  if (!config.adminEmail || !config.adminPassword) return;
  const hash = await bcrypt.hash(config.adminPassword, 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, 'Admin', 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
    [config.adminEmail.toLowerCase(), hash],
  );
}
