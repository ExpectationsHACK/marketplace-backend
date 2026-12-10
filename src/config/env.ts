import { isAbsolute, relative, resolve } from 'node:path';

// Validated environment. Fails fast at boot with every problem listed,
// rather than at the first request that happens to need a missing value.

export interface Env {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  DATABASE_URL: string;
  /** Most connections this process opens (node-postgres pool size). Keep the total across processes under the database's limit. */
  DATABASE_POOL_MAX: number;
  FRONTEND_ORIGIN: string;
  PUBLIC_BASE_URL: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  /** How long a device stays signed in without being used. */
  REFRESH_TOKEN_DAYS: number;
  OTP_DEV_ECHO: boolean;
  UPLOAD_DIR: string;
  /** ID documents and selfies: never served statically, only streamed to moderators. */
  PRIVATE_UPLOAD_DIR: string;
  /** Serve Swagger UI at /api/docs. Defaults to on, except in production. */
  SWAGGER_ENABLED: boolean;
  /** Express "trust proxy" setting: which hops may set X-Forwarded-For (the rate limiter keys on the client IP). */
  TRUST_PROXY: boolean | number | string;
  /** Where uploads live: `disk` (UPLOAD_DIR / PRIVATE_UPLOAD_DIR) or an S3-compatible bucket. */
  STORAGE_DRIVER: 'disk' | 's3';
  S3_BUCKET: string;
  /** Optional separate bucket for ID documents; defaults to S3_BUCKET (under private/). */
  S3_PRIVATE_BUCKET: string;
  S3_REGION: string;
  /** For R2, Supabase Storage, MinIO…; empty for AWS. */
  S3_ENDPOINT: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  S3_FORCE_PATH_STYLE: boolean;
  /** Who delivers texts. `log` (development) only writes them to the server log. */
  SMS_PROVIDER: 'log' | 'africastalking' | 'twilio';
  AT_USERNAME: string;
  AT_API_KEY: string;
  /** Registered alphanumeric sender ID or short code; empty uses the account default. */
  AT_SENDER_ID: string;
  AT_SANDBOX: boolean;
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  /** A sender number (+…) or a Messaging Service SID (MG…). */
  TWILIO_FROM: string;
  /** Texts a day that trigger an alert to admins (0 = off). */
  SMS_DAILY_ALERT_AT: number;
  /** Texts a day after which sending stops until midnight UTC (0 = no cap). */
  SMS_DAILY_CAP: number;
  /** Your provider's price per text, for cost estimates (0 = unknown). */
  SMS_UNIT_COST: number;
  SMS_COST_CURRENCY: string;
  /** Optional: alerts are also POSTed here as JSON `{ text }` (Slack-compatible). */
  SMS_ALERT_WEBHOOK_URL: string;
  /** Web push (VAPID) keys: `npx web-push generate-vapid-keys`. Both empty turns push off. */
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  /** Who push services contact about our pushes: a mailto: or https: URL. */
  VAPID_SUBJECT: string;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const errors: string[] = [];
  const str = (key: string, fallback?: string): string => {
    const value = raw[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (fallback !== undefined) return fallback;
    errors.push(`${key} is required`);
    return '';
  };

  const nodeEnv = str('NODE_ENV', 'development') as Env['NODE_ENV'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) errors.push('NODE_ENV must be development, test or production');

  const port = Number(str('PORT', '4000'));
  if (!Number.isInteger(port) || port <= 0) errors.push('PORT must be a positive integer');

  const jwtSecret = str('JWT_SECRET');
  if (jwtSecret && jwtSecret.length < 32) errors.push('JWT_SECRET must be at least 32 characters');

  const otpDevEcho = str('OTP_DEV_ECHO', 'false') === 'true';
  if (otpDevEcho && nodeEnv === 'production') errors.push('OTP_DEV_ECHO must be false in production');

  const smsProvider = str('SMS_PROVIDER', 'log') as Env['SMS_PROVIDER'];
  if (!['log', 'africastalking', 'twilio'].includes(smsProvider)) errors.push('SMS_PROVIDER must be log, africastalking or twilio');
  // With no texts going out and no dev echo, nobody could sign in.
  if (smsProvider === 'log' && nodeEnv === 'production') errors.push('SMS_PROVIDER must be a real provider in production (africastalking or twilio)');
  const need = (key: string) => {
    if (!(typeof raw[key] === 'string' && (raw[key] as string).length > 0)) errors.push(`${key} is required when SMS_PROVIDER=${smsProvider}`);
    return typeof raw[key] === 'string' ? (raw[key] as string) : '';
  };
  const count = (key: string, fallback: string) => {
    const n = Number(str(key, fallback));
    if (!Number.isInteger(n) || n < 0) errors.push(`${key} must be a whole number, 0 or more`);
    return n;
  };
  const unitCost = Number(str('SMS_UNIT_COST', '0'));
  if (!Number.isFinite(unitCost) || unitCost < 0) errors.push('SMS_UNIT_COST must be a number, 0 or more');
  const webhook = str('SMS_ALERT_WEBHOOK_URL', '');
  if (webhook && !webhook.startsWith('https://')) errors.push('SMS_ALERT_WEBHOOK_URL must be an https:// URL');

  const storage = str('STORAGE_DRIVER', 'disk') as Env['STORAGE_DRIVER'];
  if (!['disk', 's3'].includes(storage)) errors.push('STORAGE_DRIVER must be disk or s3');
  const s3 = (key: string) => {
    if (storage !== 's3') return '';
    if (!(typeof raw[key] === 'string' && (raw[key] as string).length > 0)) errors.push(`${key} is required when STORAGE_DRIVER=s3`);
    return typeof raw[key] === 'string' ? (raw[key] as string) : '';
  };

  const databaseUrl = str('DATABASE_URL');
  if (databaseUrl && nodeEnv === 'production') {
    const problem = databaseTlsProblem(databaseUrl);
    if (problem) errors.push(problem);
  }
  const poolMax = Number(str('DATABASE_POOL_MAX', '10'));
  if (!Number.isInteger(poolMax) || poolMax < 1) errors.push('DATABASE_POOL_MAX must be a whole number, 1 or more');

  const vapidPublic = str('VAPID_PUBLIC_KEY', '');
  const vapidPrivate = str('VAPID_PRIVATE_KEY', '');
  if (Boolean(vapidPublic) !== Boolean(vapidPrivate)) errors.push('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together: set both, or neither');
  const vapidSubject = str('VAPID_SUBJECT', '');
  if (vapidPublic && !/^(mailto:|https:\/\/)/.test(vapidSubject)) errors.push('VAPID_SUBJECT must be a mailto: or https:// URL when push is on');

  const env: Env = {
    NODE_ENV: nodeEnv,
    PORT: port,
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: poolMax,
    FRONTEND_ORIGIN: str('FRONTEND_ORIGIN', 'http://localhost:3000'),
    PUBLIC_BASE_URL: str('PUBLIC_BASE_URL', `http://localhost:${port}`),
    JWT_SECRET: jwtSecret,
    JWT_EXPIRES_IN: str('JWT_EXPIRES_IN', '15m'),
    REFRESH_TOKEN_DAYS: count('REFRESH_TOKEN_DAYS', '30'),
    OTP_DEV_ECHO: otpDevEcho,
    UPLOAD_DIR: str('UPLOAD_DIR', './uploads'),
    PRIVATE_UPLOAD_DIR: str('PRIVATE_UPLOAD_DIR', './private-uploads'),
    SWAGGER_ENABLED: str('SWAGGER_ENABLED', nodeEnv === 'production' ? 'false' : 'true') === 'true',
    TRUST_PROXY: parseTrustProxy(str('TRUST_PROXY', 'loopback')),
    STORAGE_DRIVER: storage,
    S3_BUCKET: s3('S3_BUCKET'),
    S3_PRIVATE_BUCKET: str('S3_PRIVATE_BUCKET', ''),
    S3_REGION: str('S3_REGION', 'auto'),
    S3_ENDPOINT: str('S3_ENDPOINT', ''),
    S3_ACCESS_KEY_ID: s3('S3_ACCESS_KEY_ID'),
    S3_SECRET_ACCESS_KEY: s3('S3_SECRET_ACCESS_KEY'),
    S3_FORCE_PATH_STYLE: str('S3_FORCE_PATH_STYLE', 'false') === 'true',
    SMS_PROVIDER: smsProvider,
    AT_USERNAME: smsProvider === 'africastalking' ? need('AT_USERNAME') : '',
    AT_API_KEY: smsProvider === 'africastalking' ? need('AT_API_KEY') : '',
    AT_SENDER_ID: str('AT_SENDER_ID', ''),
    AT_SANDBOX: str('AT_SANDBOX', 'false') === 'true',
    TWILIO_ACCOUNT_SID: smsProvider === 'twilio' ? need('TWILIO_ACCOUNT_SID') : '',
    TWILIO_AUTH_TOKEN: smsProvider === 'twilio' ? need('TWILIO_AUTH_TOKEN') : '',
    TWILIO_FROM: smsProvider === 'twilio' ? need('TWILIO_FROM') : '',
    SMS_DAILY_ALERT_AT: count('SMS_DAILY_ALERT_AT', '1000'),
    SMS_DAILY_CAP: count('SMS_DAILY_CAP', '0'),
    SMS_UNIT_COST: unitCost,
    SMS_COST_CURRENCY: str('SMS_COST_CURRENCY', 'USD'),
    SMS_ALERT_WEBHOOK_URL: webhook,
    VAPID_PUBLIC_KEY: vapidPublic,
    VAPID_PRIVATE_KEY: vapidPrivate,
    VAPID_SUBJECT: vapidSubject,
  };

  // Documents inside the public folder would be served to anyone.
  const inside = relative(resolve(env.UPLOAD_DIR), resolve(env.PRIVATE_UPLOAD_DIR));
  if (!inside || (!inside.startsWith('..') && !isAbsolute(inside))) {
    errors.push('PRIVATE_UPLOAD_DIR must not be UPLOAD_DIR or inside it');
  }

  if (errors.length) throw new Error(`Invalid environment:\n- ${errors.join('\n- ')}`);
  return env;
}

/**
 * A database on another machine must be reached over TLS that checks the server's
 * certificate: the connection carries phone numbers, chats and sign-in tokens.
 * (node-postgres reads sslmode and sslrootcert from the URL.)
 */
export function databaseTlsProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'DATABASE_URL is not a valid postgresql:// URL';
  }
  if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return null;
  const mode = parsed.searchParams.get('sslmode');
  if (mode === 'verify-full' || mode === 'verify-ca') return null;
  return 'DATABASE_URL must use TLS with a checked certificate in production: add ?sslmode=verify-full (and sslrootcert=<CA file> for a private CA such as the Supabase CA)';
}

/** "true"/"false", a hop count, or Express's named ranges/IP list ("loopback", "10.0.0.0/8, loopback"). */
function parseTrustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
