import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Polar webhook -> trip_passes (BA FairPrice)
// Eventos: order.paid (alta del pase), order.refunded (reembolso)
// Secretos: POLAR_WEBHOOK_SECRET (el secreto del webhook en Polar, empieza con whsec_)
//           PASS_DAYS (opcional, días del pase; por defecto 30)
// verify_jwt: false (Polar no manda token de Supabase; la seguridad es la firma)

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const PASS_DAYS = Number(Deno.env.get("PASS_DAYS") ?? "30") || 30;
const enc = new TextEncoder();

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function bytesToB64(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function hmacB64(keyBytes: Uint8Array, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToB64(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

// Standard Webhooks: firma = base64(HMAC-SHA256(id.timestamp.body)).
// Secretos nuevos (desde 8/9/2026): clave = base64 decodificado de lo que sigue a "whsec_".
// Secretos viejos de Polar: clave = bytes del texto completo "whsec_...". Probamos las dos.
export async function validSignature(raw: string, h: Headers, secret: string | undefined): Promise<boolean> {
  const id = h.get("webhook-id"), ts = h.get("webhook-timestamp"), sigHeader = h.get("webhook-signature");
  if (!secret || !id || !ts || !sigHeader) return false;
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 300) return false;
  const signed = `${id}.${ts}.${raw}`;
  const keys: Uint8Array[] = [enc.encode(secret)];
  const body = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  try { keys.unshift(b64ToBytes(body)); } catch { /* not base64 */ }
  const given = sigHeader.split(" ").map((p) => p.split(",")).filter((p) => p[0] === "v1").map((p) => p[1] ?? "");
  for (const k of keys) {
    const expected = await hmacB64(k, signed);
    if (given.some((g) => safeEqual(g, expected))) return true;
  }
  return false;
}

async function validPartner(ref: unknown): Promise<string | null> {
  if (typeof ref !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(ref.trim())) return null;
  const { data } = await supabase.from("partners").select("ref_code").eq("ref_code", ref.trim()).maybeSingle();
  return data?.ref_code ?? null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const raw = await req.text();
  if (!(await validSignature(raw, req.headers, Deno.env.get("POLAR_WEBHOOK_SECRET")))) return json({ error: "signature" }, 403);

  let payload: any;
  try { payload = JSON.parse(raw); } catch { return json({ error: "json" }, 400); }
  const type: string = payload?.type ?? "";
  const o = payload?.data ?? {};

  try {
    if (type === "order.paid") {
      const now = Date.now();
      const row = {
        polar_order_id: String(o.id),
        polar_customer_id: o.customer_id != null ? String(o.customer_id) : null,
        email: String(o.customer?.email ?? "").toLowerCase().trim(),
        amount_usd: typeof o.total_amount === "number" ? o.total_amount / 100 : 0,
        status: "active",
        partner_ref: await validPartner(o.metadata?.reference_id ?? o.metadata?.ref),
        starts_at: new Date(now).toISOString(),
        expires_at: new Date(now + PASS_DAYS * 86400000).toISOString(),
      };
      if (!row.email) return json({ ok: true, skipped: "no email" });
      const { error } = await supabase.from("trip_passes").upsert(row, { onConflict: "polar_order_id" });
      if (error) throw error;
    } else if (type === "order.refunded") {
      // Solo un reembolso total corta el pase; uno parcial lo deja activo.
      if (o.status !== "refunded") return json({ ok: true, skipped: o.status });
      const { error } = await supabase.from("trip_passes").update({ status: "refunded" }).eq("polar_order_id", String(o.id));
      if (error) throw error;
    } else {
      return json({ ok: true, ignored: type }, 202);
    }
    return json({ ok: true, type }, 202);
  } catch (e) {
    console.error(type, e);
    return json({ error: "db" }, 500);
  }
});
