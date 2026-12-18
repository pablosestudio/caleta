import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";

const siteUrl = (Deno.env.get("CALETA_SITE_URL") || "https://pablosestudio.github.io/caleta").replace(/\/$/, "");
const allowedOrigin = new URL(siteUrl).origin;
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const json = (status: number, body: Record<string, unknown>, origin: string | null) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Access-Control-Allow-Origin": origin === allowedOrigin ? allowedOrigin : "null", "Content-Type": "application/json" },
});
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]!));

const serviceClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function sendEmail(to: string, subject: string, html: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) throw new Error("Email service is not configured.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  if (!response.ok) throw new Error("Email provider rejected the message.");
}

async function notifyAdmins(requestId: string) {
  const { data: request, error: requestError } = await serviceClient.from("booking_requests")
    .select("booking_type,title,starts_at,ends_at,places,customer_name,customer_email,customer_phone,notes")
    .eq("id", requestId).single();
  if (requestError) throw requestError;
  const { data: rows, error: adminsError } = await serviceClient.from("caleta_admins").select("user_id");
  if (adminsError) throw adminsError;
  if (!rows?.length) throw new Error("No admin recipients configured.");
  const { data: userPage, error: usersError } = await serviceClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (usersError) throw usersError;
  const users = new Map(userPage.users.map((user) => [user.id, user]));
  const recipients = [...new Set(rows.map((row) => users.get(row.user_id)?.email?.toLowerCase()).filter((email): email is string => Boolean(email)))];
  if (!recipients.length) throw new Error("No admin email addresses configured.");
  const date = new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Madrid" }).format(new Date(request.starts_at));
  const kind = request.booking_type === "workshop" ? "Solicitud de plaza para taller" : "Solicitud del espacio";
  const body = `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#514941;line-height:1.6"><p style="letter-spacing:.2em">CALETA ~</p><h1 style="font-family:Georgia,serif">${kind}</h1><p><b>${escapeHtml(request.title || "Reserva")}</b><br>${escapeHtml(date)}${request.booking_type === "workshop" ? `<br>${request.places} plazas` : ""}</p><p><b>Nombre:</b> ${escapeHtml(request.customer_name)}<br><b>Correo:</b> ${escapeHtml(request.customer_email)}<br><b>Teléfono:</b> ${escapeHtml(request.customer_phone || "—")}</p>${request.notes ? `<p><b>Nota:</b><br>${escapeHtml(request.notes)}</p>` : ""}<p>Entra en el panel de administración para aceptar o rechazar esta solicitud.</p></div>`;
  const results = await Promise.allSettled(recipients.map((email) => sendEmail(email, "Nueva solicitud de reserva · Espacio Caleta", body)));
  if (results.every((result) => result.status === "rejected")) throw new Error("Could not notify any administrator.");
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") return origin === allowedOrigin ? new Response("ok", { headers: corsHeaders }) : json(403, { error: "Origen no permitido." }, origin);
  if (request.method !== "POST" || origin !== allowedOrigin) return json(403, { error: "Solicitud no permitida." }, origin);
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return json(415, { error: "Formato de solicitud no válido." }, origin);
  if (!Deno.env.get("RESEND_API_KEY") || !Deno.env.get("RESEND_FROM_EMAIL")) {
    return json(503, { error: "El sistema de reservas está terminando de configurarse. Por favor, contacta con Caleta por teléfono o Instagram." }, origin);
  }

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return json(400, { error: "Solicitud no válida." }, origin); }
  const itemType = body.item_type === "space" || body.item_type === "workshop" ? body.item_type : "";
  const places = Number(body.places);
  if (!itemType || typeof body.item_id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.item_id)) return json(400, { error: "Selecciona una fecha y un horario del calendario." }, origin);
  if (!Number.isInteger(places) || places < 1 || places > 20) return json(400, { error: "Indica un número de plazas válido." }, origin);
  const submissionKey = typeof body.submission_key === "string" && /^[0-9a-f-]{36}$/i.test(body.submission_key) ? body.submission_key : "";
  if (!submissionKey) return json(400, { error: "No se pudo identificar la solicitud. Actualiza la página e inténtalo de nuevo." }, origin);

  const { data: existing, error: existingError } = await serviceClient.from("booking_requests")
    .select("id,notification_sent_at").eq("submission_key", submissionKey).maybeSingle();
  if (existingError) return json(503, { error: "No se pudo comprobar el estado de la solicitud. Inténtalo de nuevo." }, origin);
  if (existing?.notification_sent_at) return json(200, { ok: true, request_id: existing.id, notified: true }, origin);

  let requestId = existing?.id;
  if (!requestId) {
    const { data, error } = await serviceClient.rpc("public_create_booking_request", {
      p_item_type: itemType,
      p_item_id: body.item_id,
      p_places: places,
      p_customer_name: String(body.customer_name || ""),
      p_customer_email: String(body.customer_email || ""),
      p_customer_phone: String(body.customer_phone || ""),
      p_notes: String(body.notes || ""),
      p_privacy_consent: body.privacy_consent === true,
      p_submission_key: submissionKey,
    });
    requestId = data;
    if (error || !requestId) {
      const code = error?.code || "";
      const status = code === "22023" ? 400 : code === "P0001" ? 409 : 503;
      return json(status, { error: status === 503 ? "No se pudo guardar la solicitud ahora. Contacta con Caleta por teléfono o Instagram." : error?.message || "Revisa los datos de la solicitud." }, origin);
    }
  }

  let notified = false;
  try {
    await notifyAdmins(requestId);
    const { error: notificationError } = await serviceClient.from("booking_requests").update({ notification_sent_at: new Date().toISOString() }).eq("id", requestId);
    notified = !notificationError;
  } catch { console.error(`Caleta booking notification failed for request ${requestId}`); }
  return json(201, { ok: true, request_id: requestId, notified }, origin);
});
