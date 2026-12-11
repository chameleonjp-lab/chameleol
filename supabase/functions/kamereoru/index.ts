// Supabase Edge Function `kamereoru` の入口（Deno）。
// 配備：supabase functions deploy kamereoru --no-verify-jwt （公開ゲームから匿名で呼ぶため。他のゲームの関数と同じ設定）
// 必要な環境値：SUPABASE_DB_URL（Supabase が自動で設定）、KAMEREORU_IP_SALT（頻度制限用。任意の長い文字列）、
//               KAMEREORU_ALLOWED_ORIGIN（追加の接続元。全許可の指定は使用しない）
// 秘密情報をコードやログへ書かない。
import postgres from 'npm:postgres@3.4.5';
import { createHandler } from '../_shared/kamereoru/handlers.ts';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL') ?? '', { prepare: false, max: 3, idle_timeout: 20 });

function forOrigin(allowedOrigin: string) {
  return createHandler({
    db: { query: (text: string, params: unknown[] = []) => sql.unsafe(text, params as any[]) as unknown as Promise<any[]> },
    ipSalt: Deno.env.get('KAMEREORU_IP_SALT') ?? '',
    workerSecret: Deno.env.get('KAMEREORU_TA_WORKER_SECRET') ?? '',
    allowedOrigin,
    waitUntil: (p: Promise<unknown>) => (globalThis as any).EdgeRuntime?.waitUntil?.(p),
    log: (entry: Record<string, unknown>) => console.log(JSON.stringify({ fn: 'kamereoru', ...entry })),
  });
}

// Keep per-origin handlers separate so parallel requests cannot exchange headers.
const pages = 'https://chameleonjp-lab.github.io';
const allowed = new Set([pages, 'https://chameleonjp.com']);
const configured = Deno.env.get('KAMEREORU_ALLOWED_ORIGIN');
if (configured && /^https:\/\/[^/?#\s,]+$/.test(configured)) allowed.add(configured);
const handlers = new Map(Array.from(allowed, origin => [origin, forOrigin(origin)] as const));

Deno.serve((req: Request) => {
  // Server-to-server jobs have no Origin and keep their existing authentication.
  const origin = req.headers.get('origin');
  const handle = handlers.get(origin ?? pages);
  if (!handle) return new Response(null, {status: 403, headers: {Vary: 'Origin'}});
  return handle(req);
});
