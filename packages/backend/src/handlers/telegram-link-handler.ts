import { z } from 'zod';
import { createTelegramLinkRepository } from '../services/telegram-link-repository';
import type { Env } from '../types';
import { jsonResponse } from '../utils/response';

const encoder = new TextEncoder();
const secretFormat = /^[a-f0-9]{64}$/i;
const privateStart = z.object({
  update_id: z.int(),
  message: z.object({
    chat: z.object({ type: z.literal('private'), id: z.int().positive() }),
    from: z.object({ is_bot: z.literal(false), id: z.int().positive() }),
    forward_origin: z.never().optional(),
    text: z.string().regex(/^\/start [a-f0-9]{64}$/),
  }),
});
const botIdentity = z.object({
  ok: z.literal(true),
  result: z.object({
    is_bot: z.literal(true),
    username: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{4,31}$/),
  }),
});

function reply(body: object, status = 200) {
  return jsonResponse(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

async function tokenDigest(token: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', encoder.encode(token)),
    ),
  );
}

async function botUsername(token: string) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      // This Worker's compatibility date only supports manual or follow.
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const bot = botIdentity.safeParse(await response.json());
    return bot.success ? bot.data.result.username : null;
  } catch {
    // Fetch errors can contain the bot token in the URL.
    return null;
  }
}

export async function handleTelegramLink(
  request: Request,
  env: Env,
  userId: number,
) {
  const links = createTelegramLinkRepository(env.DB);
  try {
    if (request.method === 'GET')
      return reply({ linked: await links.isLinked(userId) });
    if (request.method !== 'POST')
      return reply({ error: 'Method not allowed' }, 405);
    const origin = request.headers.get('Origin');
    if (origin && origin !== new URL(request.url).origin)
      return reply({ error: 'Forbidden' }, 403);
    if (
      !env.TELEGRAM_BOT_TOKEN ||
      !secretFormat.test(env.TELEGRAM_WEBHOOK_SECRET ?? '')
    ) {
      return reply({ error: 'Telegram unavailable' }, 503);
    }
    const bot = await botUsername(env.TELEGRAM_BOT_TOKEN);
    if (!bot) return reply({ error: 'Telegram unavailable' }, 502);

    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    if (!(await links.issue(userId, await tokenDigest(token)))) {
      return reply({ error: 'Already linked' }, 409);
    }
    return reply({ url: `https://t.me/${bot}?start=${token}` });
  } catch {
    return reply({ error: 'Link unavailable' }, 500);
  }
}

export async function handleTelegramWebhook(request: Request, env: Env) {
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (
    !secret ||
    !header ||
    !secretFormat.test(header) ||
    !secretFormat.test(secret) ||
    !crypto.subtle.timingSafeEqual(
      encoder.encode(header),
      encoder.encode(secret),
    )
  ) {
    return reply({ error: 'Invalid webhook secret' }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply({ error: 'Invalid JSON' }, 400);
  }

  // Acknowledge unrelated updates and rejected Starts so Telegram won't retry them.
  const update = privateStart.safeParse(body);
  if (update.success) {
    const { chat, from, text } = update.data.message;
    if (chat.id === from.id) {
      try {
        const digest = await tokenDigest(text.slice('/start '.length));
        await createTelegramLinkRepository(env.DB).consume(digest, chat.id);
      } catch {
        return reply({ error: 'Link unavailable' }, 500);
      }
    }
  }
  return reply({ ok: true });
}
