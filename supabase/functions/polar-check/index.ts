import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Verifica el pase de BA FairPrice. La app llama acá con POST y recibe { active, expires_at, email, code }.
//  1) { checkout_id }  -> después del pago Polar vuelve a la app con ?checkout_id=... y el pase se activa solo.
//  2) { email, code }  -> para otro celular: el mail del pago + el código del pase que muestra la app.
// Secretos: POLAR_ACCESS_TOKEN (token de organización de Polar con permiso checkouts:read, obligatorio para 1)
//           POLAR_PRODUCT_ID (opcional, el ID del producto del pase; si está, solo vale ese producto)
//           PASS_DAYS (opcional, por defecto 7)
//           POLAR_API_BASE (opcional; https://sandbox-api.polar.sh para pruebas)
// verify_jwt: false (la app no tiene usuarios; solo responde si el pase está activo).

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const API = (Deno.env.get("POLAR_API_BASE") ?? "https://api.polar.sh").replace(/\/$/, "");
const PASS_DAYS = Number(Deno.env.get("PASS_DAYS") ?? "7") || 7;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Row = { polar_checkout_id: string | null; email: string; status: string; expires_at: string };
const answer = (r: Row) => {
  const active = r.status === "active" && new Date(r.expires_at).getTime() > Date.now();
  return json({
    active,
    refunded: r.status === "refunded",
    expires_at: r.expires_at,
    email: r.email,
    checkout_id: r.polar_checkout_id,
    code: (r.polar_checkout_id ?? "").slice(0, 8).toUpperCase(),
  });
};

async function byCheckout(id: string): Promise<Response> {
  const { data: row } = await supabase.from("trip_passes")
    .select("polar_checkout_id,email,status,expires_at").eq("polar_checkout_id", id).maybeSingle();
  if (row) return answer(row as Row);

  // Todavía no está en la base: preguntarle a Polar por ese pago.
  const token = Deno.env.get("POLAR_ACCESS_TOKEN");
  if (!token) return json({ error: "config" }, 500);
  const r = await fetch(`${API}/v1/checkouts/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 404 || r.status === 422) return json({ active: false });
  if (!r.ok) { console.error("polar checkout", r.status); return json({ error: "polar" }, 502); }
  const c = await r.json();
  if (c.status === "confirmed" || c.status === "open") return json({ active: false, pending: true });
  if (c.status !== "succeeded") return json({ active: false });
  const product = Deno.env.get("POLAR_PRODUCT_ID");
  if (product && c.product_id !== product) return json({ active: false });
  const email = String(c.customer_email ?? "").toLowerCase().trim();
  if (!email) return json({ active: false });

  const start = new Date(c.modified_at ?? c.created_at ?? Date.now()).getTime();
  const newRow = {
    polar_checkout_id: id,
    polar_customer_id: c.customer_id != null ? String(c.customer_id) : null,
    email,
    amount_usd: typeof c.total_amount === "number" ? c.total_amount / 100 : 0,
    status: "active",
    starts_at: new Date(start).toISOString(),
    expires_at: new Date(start + PASS_DAYS * 86400000).toISOString(),
  };
  // Si el aviso de Polar (webhook) llegó justo antes, no se duplica: gana la fila que ya está.
  const { error } = await supabase.from("trip_passes").upsert(newRow, { onConflict: "polar_checkout_id", ignoreDuplicates: true });
  if (error) console.error("insert", error);
  const { data: saved } = await supabase.from("trip_passes")
    .select("polar_checkout_id,email,status,expires_at").eq("polar_checkout_id", id).maybeSingle();
  return answer((saved ?? newRow) as Row);
}

async function byCode(email: string, code: string): Promise<Response> {
  const c = code.toLowerCase().replace(/[^0-9a-f-]/g, "");
  if (c.length < 8) return json({ active: false });
  const { data: rows } = await supabase.from("trip_passes")
    .select("polar_checkout_id,email,status,expires_at")
    .eq("email", email).like("polar_checkout_id", `${c.slice(0, 36)}%`)
    .order("expires_at", { ascending: false }).limit(1);
  if (!rows || !rows.length) return json({ active: false });
  return answer(rows[0] as Row);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "json" }, 400); }
  try {
    const checkout = String(b?.checkout_id ?? "").trim();
    if (checkout) return UUID.test(checkout) ? await byCheckout(checkout.toLowerCase()) : json({ active: false });
    const email = String(b?.email ?? "").toLowerCase().trim();
    const code = String(b?.code ?? b?.key ?? "").trim();
    if (!email || !code || email.length > 200 || code.length > 60 || /[%_\\]/.test(email)) return json({ active: false });
    return await byCode(email, code);
  } catch (e) {
    console.error(e);
    return json({ error: "server" }, 500);
  }
});
