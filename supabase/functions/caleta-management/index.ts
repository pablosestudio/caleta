import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://pablosestudio.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
function adminSchemaProblem(error: { code?: string; message?: string }) {
  const detail = `${error.code || ""} ${error.message || ""}`.toLowerCase();
  if (detail.includes("caleta_only_one_admin")) {
    return { error: "La base de datos aún conserva el límite de un solo administrador. Aplica la migración 202611020001_admin_team_repair.sql en Supabase.", status: 503 };
  }
  if (/relation.{0,80}caleta_admins.{0,40}(does not exist|not found)/.test(detail)) {
    return { error: "No existe la tabla de administradores en la base de datos. Aplica las migraciones de Caleta en Supabase.", status: 503 };
  }
  if (/role.{0,60}(does not exist|schema cache|could not find)|could not find.{0,60}role/.test(detail)) {
    return { error: "Falta actualizar el esquema del equipo administrador. Aplica la migración 202611020001_admin_team_repair.sql en Supabase.", status: 503 };
  }
  return null;
}

function managementFailure(error: unknown) {
  const reference = crypto.randomUUID();
  const details = error instanceof Error ? error.message : String(error);
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code || "") : "";
  console.error(`Caleta management request failed (${reference})`, { code, details });
  const lower = `${code} ${details}`.toLowerCase();
  const schemaProblem = adminSchemaProblem({ code, message: details });
  if (schemaProblem) return json(schemaProblem.status, { error: schemaProblem.error, reference });
  if (/resend|sender|domain.*verif|remitente/.test(lower)) {
    return json(503, { error: "No se pudo enviar el correo de invitación. Revisa la configuración de Resend y el remitente verificado.", reference });
  }
  if (/service.?role|invalid api key|permission denied|not authorized/.test(lower)) {
    return json(503, { error: "La función segura no tiene configurados los permisos de Supabase necesarios para gestionar cuentas.", reference });
  }
  return json(500, { error: "No se pudo completar la acción. Consulta los registros de caleta-management con esta referencia.", reference });
}
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]!));

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const adminClient = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const siteUrl = (Deno.env.get("CALETA_SITE_URL") || "https://pablosestudio.github.io/caleta").replace(/\/$/, "");

async function requireAdmin(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { error: "Inicia sesión para continuar.", status: 401 as const };
  const publicKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!publicKey) return { error: "Falta configurar la clave pública de Supabase en la función.", status: 500 as const };
  const caller = createClient(supabaseUrl, publicKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await caller.auth.getUser(token);
  if (userError || !userData.user) return { error: "La sesión no es válida.", status: 401 as const };
  const { data: adminRow, error: adminError } = await adminClient.from("caleta_admins").select("user_id,role").eq("user_id", userData.user.id).maybeSingle();
  if (adminError || !adminRow) return { error: "Esta cuenta no tiene permisos de administración.", status: 403 as const };
  return { user: userData.user, admin: adminRow, status: 200 as const };
}

async function sendEmail(to: string, subject: string, html: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) throw new Error("Falta configurar Resend y un remitente verificado en Supabase.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result?.message === "string" ? result.message : "El proveedor de correo rechazó el mensaje.");
  return result;
}

async function listAdmins() {
  const { data: roleRows, error: roleError } = await adminClient.from("caleta_admins").select("user_id,role,created_at").order("created_at", { ascending: true });
  if (roleError) throw roleError;
  const { data: users, error: usersError } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (usersError) throw usersError;
  const byId = new Map(users.users.map((user) => [user.id, user]));
  return (roleRows || []).map((row) => {
    const user = byId.get(row.user_id);
    return { id: row.user_id, role: row.role, email: user?.email || "Cuenta sin correo", created_at: row.created_at, last_sign_in_at: user?.last_sign_in_at || null };
  });
}

async function inviteAdmin(email: string, actorRole: string) {
  // Existing confirmed users may be granted access without an email provider.
  // New invitations remain a separate, email-dependent flow.
  if (actorRole !== "owner") return { error: "Solo la cuenta titular puede modificar el equipo administrador.", status: 403 };
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) return { error: "Escribe un correo válido.", status: 400 };
  const { data: userPage, error: listError } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listError) throw listError;
  const existing = userPage.users.find((user) => user.email?.toLowerCase() === normalized);
  if (existing) {
    if (!existing.email_confirmed_at) return { error: "Ya existe una invitación pendiente para ese correo. Revisa Auth → Users en Supabase.", status: 409 };
    const { error } = await adminClient.from("caleta_admins").insert({ user_id: existing.id, role: "admin" });
    const schemaProblem = error && adminSchemaProblem(error);
    if (schemaProblem) return schemaProblem;
    if (error?.code === "23505") return { error: "Ese usuario ya es administrador.", status: 409 };
    if (error) throw error;
    return { ok: true, message: "Cuenta existente añadida como administradora. Ya puede entrar con su contraseña." };
  }

  if (decision !== "payment_received" && (!Deno.env.get("RESEND_API_KEY") || !Deno.env.get("RESEND_FROM_EMAIL"))) {
    return { error: "No se puede invitar todavía a un correo nuevo: falta configurar Resend y un remitente verificado en la función segura. Si esa persona ya tiene una cuenta confirmada en Supabase, puede añadirse igualmente.", status: 503 };
  }

  const redirectTo = `${siteUrl}/admin.html?set-password=1`;
  const { data: invite, error: inviteError } = await adminClient.auth.admin.generateLink({ type: "invite", email: normalized, options: { redirectTo } });
  if (inviteError || !invite.user || !invite.properties?.action_link) throw inviteError || new Error("No se pudo generar la invitación segura.");
  const { error: roleError } = await adminClient.from("caleta_admins").insert({ user_id: invite.user.id, role: "admin" });
  if (roleError) {
    await adminClient.auth.admin.deleteUser(invite.user.id);
    const schemaProblem = adminSchemaProblem(roleError);
    if (schemaProblem) return schemaProblem;
    if (roleError.code === "23505") return { error: "Ese usuario ya es administrador.", status: 409 };
    throw roleError;
  }
  try {
    const link = escapeHtml(invite.properties.action_link);
    await sendEmail(normalized, "Invitación al panel de Espacio Caleta", `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#514941;line-height:1.6"><h1 style="font-family:Georgia,serif">Te han invitado al panel de Caleta</h1><p>Usa este enlace seguro para confirmar tu acceso y crear tu propia contraseña.</p><p><a href="${link}" style="display:inline-block;background:#514941;color:white;padding:13px 20px;text-decoration:none">Aceptar invitación</a></p><p>Si no esperabas esta invitación, puedes ignorar este mensaje.</p></div>`);
  } catch (error) {
    await adminClient.from("caleta_admins").delete().eq("user_id", invite.user.id);
    await adminClient.auth.admin.deleteUser(invite.user.id);
    throw error;
  }
  return { ok: true, message: `Invitación enviada a ${normalized}. La persona definirá su contraseña desde el enlace.` };
}

async function createAdminAccount(email: string, emailConfirmation: string, password: string, actorRole: string) {
  if (actorRole !== "owner") return { error: "Solo la cuenta titular puede crear otros accesos administradores.", status: 403 };
  const normalized = email.trim().toLowerCase();
  const confirmedEmail = emailConfirmation.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) return { error: "Escribe un correo válido.", status: 400 };
  if (confirmedEmail !== normalized) return { error: "Los correos no coinciden. Revísalos antes de crear la cuenta.", status: 400 };
  if (password.length < 12 || password.length > 128) return { error: "La contraseña debe tener entre 12 y 128 caracteres.", status: 400 };

  const { data: userPage, error: listError } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listError) throw listError;
  if (userPage.users.some((user) => user.email?.toLowerCase() === normalized)) return { error: "Ese correo ya tiene una cuenta en Supabase. Comprueba el correo o añade la cuenta existente desde el panel.", status: 409 };

  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email: normalized,
    password,
    email_confirm: true,
  });
  if (createError || !created.user) {
    const message = createError?.message?.toLowerCase() || "";
    if (/already|registered|exists|duplicate/.test(message)) return { error: "Ese correo ya tiene una cuenta en Supabase.", status: 409 };
    return { error: createError?.message || "Supabase no pudo crear la cuenta.", status: 400 };
  }

  const { error: roleError } = await adminClient.from("caleta_admins").insert({ user_id: created.user.id, role: "admin" });
  if (roleError) {
    await adminClient.auth.admin.deleteUser(created.user.id);
    const schemaProblem = adminSchemaProblem(roleError);
    if (schemaProblem) return schemaProblem;
    if (roleError.code === "23505") return { error: "La cuenta ya tiene permisos de administración.", status: 409 };
    throw roleError;
  }
  return { ok: true, message: `Cuenta creada para ${normalized}. Comparte la contraseña por un canal privado; no se ha enviado ningún correo.` };
}

async function addExistingAdmin(email: string, actorRole: string) {
  if (actorRole !== "owner") return { error: "Solo la cuenta titular puede modificar el equipo administrador.", status: 403 };
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) return { error: "Escribe un correo válido.", status: 400 };
  const { data, error } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw error;
  const user = data.users.find((item) => item.email?.toLowerCase() === normalized);
  if (!user) return { error: "No existe una cuenta con ese correo. Usa el formulario para crear una cuenta nueva.", status: 404 };
  if (!user.email_confirmed_at) return { error: "Ese correo aún no está confirmado en Supabase. Confírmalo o crea la cuenta desde el formulario superior.", status: 409 };
  const { error: roleError } = await adminClient.from("caleta_admins").insert({ user_id: user.id, role: "admin" });
  const schemaProblem = roleError && adminSchemaProblem(roleError);
  if (schemaProblem) return schemaProblem;
  if (roleError?.code === "23505") return { error: "Esa cuenta ya tiene acceso de administración.", status: 409 };
  if (roleError) throw roleError;
  return { ok: true, message: `Se ha dado acceso de administración a ${normalized}. Puede entrar con su contraseña actual.` };
}

async function removeAdmin(id: string, actorRole: string) {
  if (actorRole !== "owner") return { error: "Solo la cuenta titular puede modificar el equipo administrador.", status: 403 };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Cuenta no válida.", status: 400 };
  const { data: target, error: targetError } = await adminClient.from("caleta_admins").select("user_id,role").eq("user_id", id).maybeSingle();
  if (targetError) throw targetError;
  if (!target) return { error: "La cuenta ya no figura como administradora.", status: 404 };
  if (target.role === "owner") return { error: "La cuenta titular no se puede retirar desde el panel.", status: 409 };
  const { count, error: countError } = await adminClient.from("caleta_admins").select("user_id", { count: "exact", head: true });
  if (countError) throw countError;
  if ((count || 0) <= 1) return { error: "Debe quedar al menos una cuenta administradora.", status: 409 };
  const { error } = await adminClient.from("caleta_admins").delete().eq("user_id", id);
  if (error) throw error;
  return { ok: true, message: "Se han retirado los permisos de administración. La cuenta de inicio de sesión no se ha eliminado." };
}

async function newsletterOverview() {
  const [{ count: active, error: activeError }, { count: pending, error: pendingError }, { data: subscribers, error: listError }, { data: campaigns, error: campaignError }] = await Promise.all([
    adminClient.from("newsletter_subscribers").select("id", { count: "exact", head: true }).eq("status", "active"),
    adminClient.from("newsletter_subscribers").select("id", { count: "exact", head: true }).eq("status", "pending"),
    adminClient.from("newsletter_subscribers").select("id,email,status,consented_at,confirmed_at").order("consented_at", { ascending: false }).limit(300),
    adminClient.from("newsletter_campaigns").select("id,subject,status,recipient_count,sent_count,failed_count,created_at,finished_at").order("created_at", { ascending: false }).limit(20),
  ]);
  if (activeError || pendingError || listError || campaignError) throw activeError || pendingError || listError || campaignError;
  return { active: active || 0, pending: pending || 0, subscribers: subscribers || [], campaigns: campaigns || [], emailConfigured: Boolean(Deno.env.get("RESEND_API_KEY") && Deno.env.get("RESEND_FROM_EMAIL")) };
}

async function sendCampaign(actorId: string, subject: string, body: string) {
  const cleanSubject = subject.trim(), cleanBody = body.trim();
  if (cleanSubject.length < 3 || cleanSubject.length > 160 || cleanBody.length < 5 || cleanBody.length > 6000) return { error: "Revisa el asunto y el texto (máximo 6.000 caracteres).", status: 400 };
  const { data: subscribers, error: listError } = await adminClient.from("newsletter_subscribers").select("id,email,unsubscribe_token").eq("status", "active").order("consented_at", { ascending: true }).limit(1000);
  if (listError) throw listError;
  if (!subscribers?.length) return { error: "Todavía no hay personas con el correo confirmado y permiso activo.", status: 409 };
  const { data: campaign, error: campaignError } = await adminClient.from("newsletter_campaigns").insert({ subject: cleanSubject, body: cleanBody, created_by: actorId, recipient_count: subscribers.length, status: "sending" }).select("id").single();
  if (campaignError) throw campaignError;

  const apiKey = Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("RESEND_FROM_EMAIL");
  if (!apiKey || !from) {
    await adminClient.from("newsletter_campaigns").update({ status: "failed", failed_count: subscribers.length, finished_at: new Date().toISOString() }).eq("id", campaign.id);
    return { error: "El envío de noticias aún no está activado. Falta configurar Resend y un remitente verificado.", status: 503 };
  }
  const safeSubject = escapeHtml(cleanSubject);
  const safeBody = escapeHtml(cleanBody).replace(/\r?\n/g, "<br>");
  let sent = 0, failed = 0;
  for (let offset = 0; offset < subscribers.length; offset += 100) {
    const recipients = subscribers.slice(offset, offset + 100);
    const emails = recipients.map((subscriber) => {
      const unsubscribe = `${siteUrl}/?caleta_newsletter=unsubscribe&token=${subscriber.unsubscribe_token}`;
      return { from, to: [subscriber.email], subject: cleanSubject, html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#514941;line-height:1.7"><p style="letter-spacing:.2em">CALETA ~</p><h1 style="font-family:Georgia,serif">${safeSubject}</h1><p>${safeBody}</p><hr style="border:0;border-top:1px solid #e5ddd4;margin:32px 0"><p style="font-size:12px;color:#81766d">Recibes este correo porque aceptaste recibir novedades de Espacio Caleta. <a href="${unsubscribe}" style="color:#9b6b52">Cancelar suscripción</a>.</p></div>`, headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
    });
    const response = await fetch("https://api.resend.com/emails/batch", {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `caleta-campaign-${campaign.id}-${offset / 100}` }, body: JSON.stringify(emails),
    });
    const result = await response.json().catch(() => ({}));
    const ids = Array.isArray(result?.data) ? result.data : [];
    const batchOk = response.ok && ids.length === recipients.length;
    const rows = recipients.map((subscriber, index) => ({ campaign_id: campaign.id, subscriber_id: subscriber.id, status: batchOk ? "sent" : "failed", provider_message_id: batchOk ? ids[index]?.id || null : null, error_code: batchOk ? null : String(result?.name || "provider_error").slice(0, 80) }));
    const { error: deliveryError } = await adminClient.from("newsletter_campaign_deliveries").insert(rows);
    if (!deliveryError && batchOk) sent += recipients.length; else failed += recipients.length;
  }
  const status = failed === 0 ? "sent" : sent > 0 ? "partial" : "failed";
  const { error: finishError } = await adminClient.from("newsletter_campaigns").update({ status, sent_count: sent, failed_count: failed, finished_at: new Date().toISOString() }).eq("id", campaign.id);
  if (finishError) throw finishError;
  return { ok: failed === 0, message: `Envío terminado: ${sent} enviados y ${failed} con error.`, sent, failed };
}

async function decideBooking(body: Record<string, unknown>) {
  const id = String(body.booking_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "Solicitud no válida.", status: 400 };
  const decision = String(body.decision || "");
  if (!["approve", "reject", "payment_received"].includes(decision)) return { error: "Acción no válida.", status: 400 };
  if (!Deno.env.get("RESEND_API_KEY") || !Deno.env.get("RESEND_FROM_EMAIL")) {
    return { error: "No se puede notificar a la persona todavía. Configura Resend y un remitente verificado en Supabase antes de gestionar solicitudes desde aquí.", status: 503 };
  }
  await adminClient.rpc("public_expire_overdue_booking_requests");
  const { data: booking, error: bookingError } = await adminClient.from("booking_requests")
    .select("id,booking_type,title,starts_at,ends_at,places,customer_name,customer_email,status,deposit_amount,payment_deadline")
    .eq("id", id).maybeSingle();
  if (bookingError) throw bookingError;
  if (!booking) return { error: "La solicitud ya no existe.", status: 404 };

  const now = new Date();
  let nextStatus = "", patch: Record<string, unknown> = {}, subject = "", emailBody = "";
  const date = new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Madrid" }).format(new Date(booking.starts_at));
  const kind = booking.booking_type === "workshop" ? "taller" : "espacio";
  if (decision === "approve") {
    if (booking.status !== "pending_review") return { error: "La solicitud ya no está pendiente de revisión.", status: 409 };
    const rawAmount = Number(body.deposit_amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 100000 || Math.round(rawAmount * 100) !== rawAmount * 100) return { error: "Indica una señal válida con un máximo de dos decimales.", status: 400 };
    const instructions = String(body.payment_instructions || "").trim();
    const paymentUrl = String(body.payment_url || "").trim();
    if (instructions.length > 1500) return { error: "Las instrucciones de pago no pueden superar 1.500 caracteres.", status: 400 };
    if (paymentUrl) {
      try { const url = new URL(paymentUrl); if (url.protocol !== "https:" || url.username || url.password || paymentUrl.length > 2000) throw new Error("invalid"); }
      catch { return { error: "El enlace de pago debe ser una dirección HTTPS válida.", status: 400 }; }
    }
    if (!instructions && !paymentUrl) return { error: "Indica cómo puede pagar la señal o añade un enlace de pago.", status: 400 };
    nextStatus = "awaiting_payment";
    const deadline = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    patch = { status: nextStatus, deposit_amount: Math.round(rawAmount * 100) / 100, payment_deadline: deadline.toISOString(), payment_instructions: instructions || null, payment_url: paymentUrl || null };
    const deadlineLabel = new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Madrid" }).format(deadline);
    emailBody = `<p>Caleta ha aceptado tu solicitud del ${kind} <b>${escapeHtml(booking.title || "")}</b> para el ${escapeHtml(date)}.</p><p>Para confirmar la reserva, paga la señal de <b>${Math.round(rawAmount * 100) / 100} €</b> antes del <b>${escapeHtml(deadlineLabel)}</b> (24 horas).</p>${instructions ? `<p>${escapeHtml(instructions).replace(/\r?\n/g, "<br>")}</p>` : ""}${paymentUrl ? `<p><a href="${escapeHtml(paymentUrl)}" style="display:inline-block;background:#514941;color:white;padding:13px 20px;text-decoration:none">Pagar la señal</a></p>` : ""}<p>La reserva quedará confirmada cuando Caleta registre el pago.</p>`;
    subject = "Tu solicitud ha sido aceptada · Espacio Caleta";
  } else if (decision === "reject") {
    if (booking.status !== "pending_review") return { error: "La solicitud ya no está pendiente de revisión.", status: 409 };
    nextStatus = "rejected"; patch = { status: nextStatus };
    subject = "Respuesta a tu solicitud · Espacio Caleta";
    emailBody = `<p>Gracias por pensar en Caleta. En esta ocasión no podemos aceptar la solicitud del ${kind} para el ${escapeHtml(date)}.</p><p>Si necesitas más información, puedes responder a este correo o contactar con Caleta.</p>`;
  } else {
    if (booking.status !== "awaiting_payment" || !booking.payment_deadline || new Date(booking.payment_deadline) <= now) return { error: "El plazo de pago ha vencido o la solicitud ya no está pendiente de pago.", status: 409 };
    nextStatus = "confirmed"; patch = { status: nextStatus };
    subject = "Tu reserva está confirmada · Espacio Caleta";
    emailBody = `<p>Caleta ha registrado el pago de la señal. Tu reserva del ${kind} <b>${escapeHtml(booking.title || "")}</b> para el ${escapeHtml(date)} está confirmada.</p><p>Gracias por elegir Caleta. ¡Nos vemos pronto!</p>`;
  }

  const { data: updated, error: updateError } = await adminClient.from("booking_requests").update(patch).eq("id", id).eq("status", booking.status).select("id").maybeSingle();
  if (updateError) throw updateError;
  if (!updated) return { error: "La solicitud ha cambiado mientras la gestionabas. Actualiza la lista e inténtalo de nuevo.", status: 409 };
  try {
    await sendEmail(booking.customer_email, subject, `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#514941;line-height:1.7"><p style="letter-spacing:.2em">CALETA ~</p><h1 style="font-family:Georgia,serif">${decision === "approve" ? "Solicitud aceptada" : decision === "reject" ? "Respuesta de Caleta" : "Reserva confirmada"}</h1><p>Hola ${escapeHtml(booking.customer_name)},</p>${emailBody}<p>Un saludo,<br>Espacio Caleta</p></div>`);
  } catch {
    if (decision === "payment_received") {
      return { ok: true, message: "Señal registrada y reserva confirmada, pero no se pudo enviar el correo. Contacta con la persona para confirmarlo." };
    }
    const rollback = decision === "approve"
      ? { status: "pending_review", deposit_amount: null, payment_deadline: null, payment_instructions: null, payment_url: null }
      : { status: booking.status };
    await adminClient.from("booking_requests").update(rollback).eq("id", id).eq("status", nextStatus);
    return { error: "No se pudo enviar el correo. La decisión no se ha guardado; revisa Resend y vuelve a intentarlo.", status: 503 };
  }
  return { ok: true, message: decision === "approve" ? "Solicitud aceptada y correo con señal e instrucciones enviado. La persona tiene 24 horas para pagar." : decision === "reject" ? "Solicitud rechazada y respuesta enviada por correo." : "Señal registrada y confirmación enviada por correo." };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    const origin = request.headers.get("origin");
    if (origin !== corsHeaders["Access-Control-Allow-Origin"]) return new Response(null, { status: 403 });
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST" || request.headers.get("origin") !== corsHeaders["Access-Control-Allow-Origin"]) return json(403, { error: "Solicitud no permitida." });
  const auth = await requireAdmin(request);
  if ("error" in auth) return json(auth.status, { error: auth.error });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return json(400, { error: "Solicitud no válida." }); }
  try {
    let result: Record<string, unknown>;
    switch (body.action) {
      case "list_admins": result = { admins: await listAdmins(), currentRole: auth.admin.role, emailConfigured: Boolean(Deno.env.get("RESEND_API_KEY") && Deno.env.get("RESEND_FROM_EMAIL")), directAdminCreationAvailable: true }; break;
      case "invite_admin": result = await inviteAdmin(String(body.email || ""), auth.admin.role); break;
      case "create_admin": result = await createAdminAccount(String(body.email || ""), String(body.email_confirmation || ""), String(body.password || ""), auth.admin.role); break;
      case "add_existing_admin": result = await addExistingAdmin(String(body.email || ""), auth.admin.role); break;
      case "remove_admin": result = await removeAdmin(String(body.user_id || ""), auth.admin.role); break;
      case "newsletter_overview": result = await newsletterOverview(); break;
      case "send_campaign": result = await sendCampaign(auth.user.id, String(body.subject || ""), String(body.body || "")); break;
      case "decide_booking": result = await decideBooking(body); break;
      default: return json(400, { error: "Acción desconocida." });
    }
    return json(typeof result.status === "number" ? result.status as number : 200, result);
  } catch (error) {
    return managementFailure(error);
  }
});
