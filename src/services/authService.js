import bcrypt from 'bcrypt';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { signToken, publicUser } from '../utils/token.js';

const SALT_ROUNDS = 12;

export async function signup({ name, email, password }) {
  const normalizedEmail = email.toLowerCase().trim();
  if (await User.exists({ email: normalizedEmail })) {
    throw AppError.conflict('An account with that email already exists');
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const user = await User.create({ name: name.trim(), email: normalizedEmail, passwordHash });

  return { token: signToken(user), user: publicUser(user) };
}

export async function login({ email, password }) {
  // select('+passwordHash') is required because the field is select:false by default.
  const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw AppError.unauthorized('Invalid email or password');
  }
  return { token: signToken(user), user: publicUser(user) };
}

export async function getUserById(id) {
  const user = await User.findById(id);
  if (!user) throw AppError.notFound('User not found');
  return publicUser(user);
}
