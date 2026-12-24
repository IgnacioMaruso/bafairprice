import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// Verifica el pase de BA FairPrice: email + license key de Polar.
// La app llama acá (POST { email, key }) y recibe { active, expires_at }.
// Secretos: POLAR_ORG_ID (ID de tu organización en Polar, obligatorio)
//           POLAR_BENEFIT_ID (opcional, el beneficio License Key del pase)
//           PASS_DAYS (opcional, por defecto 30; solo si la clave no trae vencimiento)
//           POLAR_API_BASE (opcional; https://sandbox-api.polar.sh para pruebas)
// verify_jwt: false (la app no tiene usuarios; esto solo responde sí o no).

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const API = (Deno.env.get("POLAR_API_BASE") ?? "https://api.polar.sh").replace(/\/$/, "");
const PASS_DAYS = Number(Deno.env.get("PASS_DAYS") ?? "30") || 30;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const orgId = Deno.env.get("POLAR_ORG_ID");
  if (!orgId) return json({ error: "config" }, 500);

  let email = "", key = "";
  try {
    const b = await req.json();
    email = String(b?.email ?? "").toLowerCase().trim();
    key = String(b?.key ?? "").trim();
  } catch { return json({ error: "json" }, 400); }
  if (!email || !key || email.length > 200 || key.length > 200) return json({ active: false });

  // Endpoint público de Polar (no necesita token).
  const body: Record<string, unknown> = { key, organization_id: orgId };
  const benefitId = Deno.env.get("POLAR_BENEFIT_ID");
  if (benefitId) body.benefit_id = benefitId;
  const r = await fetch(`${API}/v1/customer-portal/license-keys/validate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 404 || r.status === 422) return json({ active: false });
  if (!r.ok) { console.error("polar validate", r.status); return json({ error: "polar" }, 502); }
  const v = await r.json();

  // La clave tiene que ser del mismo email con el que pagó.
  if (String(v?.customer?.email ?? "").toLowerCase().trim() !== email) return json({ active: false });

  let expires = v?.expires_at ? new Date(v.expires_at) : new Date(new Date(v.created_at).getTime() + PASS_DAYS * 86400000);
  if (!(expires.getTime() > Date.now())) return json({ active: false });

  // Si el único pedido de ese email está reembolsado, no hay pase.
  const { data: rows } = await supabase.from("trip_passes").select("status").eq("email", email);
  if (rows && rows.length && rows.every((x) => x.status === "refunded")) return json({ active: false });

  return json({ active: true, expires_at: expires.toISOString() });
});
