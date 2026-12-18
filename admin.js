import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";
import { copyFields, imageFields, themeFields, editorSections, sectionForCopy, resolveCaletaImage } from "./content-fields.js?v=20261214-1";

const initialQuery = new URLSearchParams(location.search);
const initialHash = new URLSearchParams(location.hash.slice(1));
const authUrlParam = (key) => initialQuery.get(key) || initialHash.get(key) || "";
const initialAuthError = authUrlParam("error_code") || authUrlParam("error") || authUrlParam("error_description");
let inviteRequested = initialQuery.get("set-password") === "1" || authUrlParam("type") === "invite";
let recoveryRequested = initialQuery.has("code") || initialQuery.has("token_hash") ||
  authUrlParam("type") === "recovery" || inviteRequested;
let recoveryInProgress = false;
const config = window.CALETA_SUPABASE || {};
const configured = Boolean(config.url && config.publishableKey);
const supabase = configured ? createClient(config.url, config.publishableKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
}) : null;
const loginView = document.querySelector("#login-view");
const dashboardView = document.querySelector("#dashboard-view");
const message = document.querySelector("#login-message");
const status = document.querySelector("#dashboard-status");
const monthCursor = new Date();
let currentUser = null;
let contentDraft = { copy: { es: {}, en: {} }, images: {} };
window.addEventListener("message", (event) => {
  if (event.origin === location.origin && event.source === document.querySelector("#public-preview")?.contentWindow && event.data?.type === "caleta-preview-ready") sendPreview();
});

const fmtDate = (value, options = { day: "numeric", month: "short", year: "numeric" }) =>
  new Intl.DateTimeFormat("es-ES", options).format(new Date(value));
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
function setMessage(text, target = message) { target.textContent = text; }
function showLogin() { loginView.classList.remove("is-hidden"); dashboardView.classList.add("is-hidden"); document.querySelector("#recovery-view").classList.add("is-hidden"); }
function showRecovery() { loginView.classList.add("is-hidden"); dashboardView.classList.add("is-hidden"); document.querySelector("#recovery-view").classList.remove("is-hidden"); }
function clearAuthCallbackUrl() { history.replaceState(null, "", location.pathname); }
function recoveryLinkErrorMessage() {
  const details = `${authUrlParam("error_code")} ${authUrlParam("error")} ${authUrlParam("error_description")}`.toLowerCase();
  return /expired|invalid|otp_expired|token/.test(details)
    ? "Este enlace ha caducado o ya se ha utilizado. Vuelve al acceso y solicita uno nuevo."
    : "No se pudo validar el enlace. Vuelve al acceso y solicita otro restablecimiento.";
}
function passwordUpdateErrorMessage(error) {
  const details = `${error?.name || ""} ${error?.code || ""} ${error?.message || ""}`.toLowerCase();
  if (/sessionmissing|session.*(missing|expired)|token.*(invalid|expired)|otp_expired|status.?401|status.?403/.test(details)) {
    return "El enlace de recuperación ya no está activo. Vuelve al acceso y solicita uno nuevo.";
  }
  if (/weak_password|password.*(weak|short|length)|at least .*characters/.test(details)) {
    return "La contraseña no cumple los requisitos de seguridad. Usa al menos 12 caracteres y prueba otra distinta.";
  }
  return error?.message
    ? `No se pudo guardar la contraseña: ${error.message}`
    : "No se pudo guardar la contraseña. Vuelve al acceso y solicita otro enlace.";
}
function showDashboard(user) {
  currentUser = user;
  loginView.classList.add("is-hidden"); document.querySelector("#recovery-view").classList.add("is-hidden"); dashboardView.classList.remove("is-hidden");
  document.querySelector("#admin-email").textContent = user.email || "Administración";
  loadDashboard();
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!configured) return setMessage("El acceso seguro aún no está conectado. Falta configurar el proyecto privado de Caleta.");
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true; setMessage("Comprobando acceso…");
  const data = new FormData(event.currentTarget);
  const { data: auth, error } = await supabase.auth.signInWithPassword({
    email: data.get("email"), password: data.get("password")
  });
  button.disabled = false;
  if (error || !auth.user) return setMessage("No se pudo iniciar sesión. Revisa tus datos o solicita un restablecimiento.");
  const { data: authorized, error: roleError } = await supabase.rpc("is_caleta_admin");
  if (roleError || authorized !== true) {
    await supabase.auth.signOut();
    return setMessage("Esta cuenta no tiene acceso al panel.");
  }
  event.currentTarget.reset(); setMessage(""); showDashboard(auth.user);
});

document.querySelector("#forgot-password").addEventListener("click", async () => {
  if (!configured) return setMessage("El acceso aún no está conectado. Cuando se active, podrás solicitar el cambio aquí.");
  const email = document.querySelector('#login-form [name="email"]').value.trim();
  if (!email) return setMessage("Escribe primero el correo de administración.");
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}${location.pathname}` });
  setMessage(error ? "No se pudo iniciar el restablecimiento. Contacta con soporte." : "Si el correo pertenece a la cuenta autorizada, recibirá instrucciones para cambiar la contraseña.");
});
document.querySelector("#recovery-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = new FormData(event.currentTarget);
  const password = fields.get("password");
  if (password !== fields.get("confirmation")) return setMessage("Las contraseñas no coinciden.", document.querySelector("#recovery-message"));
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return setMessage(passwordUpdateErrorMessage(error), document.querySelector("#recovery-message"));
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.email) document.querySelector('#login-form [name="email"]').value = session.user.email;
    recoveryRequested = false; recoveryInProgress = false; inviteRequested = false;
    await supabase.auth.signOut();
    clearAuthCallbackUrl();
    showLogin();
    setMessage("Contraseña actualizada. Inicia sesión con el correo de Caleta y la nueva contraseña.");
  } catch (error) {
    setMessage(passwordUpdateErrorMessage(error), document.querySelector("#recovery-message"));
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#recovery-back").addEventListener("click", async () => {
  recoveryRequested = false; recoveryInProgress = false; inviteRequested = false;
  await supabase?.auth.signOut();
  clearAuthCallbackUrl();
  showLogin();
  setMessage("Escribe el correo de administración y pulsa «He olvidado mi contraseña» para pedir otro enlace.");
});

document.querySelector("#logout").addEventListener("click", async () => {
  await supabase?.auth.signOut(); currentUser = null; showLogin();
});
document.querySelector("#open-password-change").addEventListener("click", () => {
  document.querySelector("#password-change-form").reset();
  document.querySelector("#password-change-status").textContent = "";
  document.querySelector("#password-change-dialog").showModal();
});
document.querySelector("#password-change-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, fields = new FormData(form), password = String(fields.get("password") || ""), messageNode = document.querySelector("#password-change-status"), button = form.querySelector("button[type=submit]");
  if (password !== fields.get("confirmation")) return setMessage("Las contraseñas no coinciden.", messageNode);
  if (password.length < 12) return setMessage("Usa al menos 12 caracteres.", messageNode);
  button.disabled = true; messageNode.textContent = "Guardando…";
  try {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return setMessage(passwordUpdateErrorMessage(error), messageNode);
    form.reset(); document.querySelector("#password-change-dialog").close(); setMessage("Contraseña actualizada.", status);
  } catch (error) {
    setMessage(error.message || "No se pudo cambiar la contraseña.", messageNode);
  } finally { button.disabled = false; }
});
function selectPanel(panelId) {
  document.querySelectorAll(".tab").forEach((item) => item.classList.toggle("is-active", item.dataset.panel === panelId));
  document.querySelectorAll(".panel").forEach((panel) => panel.classList.toggle("is-hidden", panel.id !== panelId));
  document.querySelector(`[data-panel="${panelId}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
if (supabase) {
  supabase.auth.onAuthStateChange((event, session) => {
    if (session?.user && (event === "PASSWORD_RECOVERY" || recoveryInProgress || recoveryRequested || (event === "SIGNED_IN" && inviteRequested))) {
      recoveryInProgress = true; recoveryRequested = false; inviteRequested = false;
      clearAuthCallbackUrl();
      setMessage("", document.querySelector("#recovery-message"));
      return showRecovery();
    }
    if (event === "INITIAL_SESSION" && initialAuthError) return showLogin();
    if (!session?.user) {
      if (recoveryInProgress) {
        recoveryInProgress = false;
        showLogin();
        return setMessage("La sesión de recuperación ha caducado. Solicita un enlace nuevo.");
      }
      return showLogin();
    }
    window.setTimeout(async () => {
      const { data, error } = await supabase.rpc("is_caleta_admin");
      if (!error && data === true) showDashboard(session.user);
      else { await supabase.auth.signOut(); showLogin(); }
    }, 0);
  });
}

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => {
  selectPanel(tab.dataset.panel);
}));
document.querySelector("#open-content-panel").addEventListener("click", () => {
  selectPanel("content-panel");
  document.querySelector("#content-panel").scrollIntoView({ behavior: "smooth", block: "start" });
});
document.querySelector("#previous-month").addEventListener("click", () => { monthCursor.setMonth(monthCursor.getMonth() - 1); loadCalendar(); });
document.querySelector("#next-month").addEventListener("click", () => { monthCursor.setMonth(monthCursor.getMonth() + 1); loadCalendar(); });
document.querySelector("#today-button").addEventListener("click", () => { monthCursor.setTime(Date.now()); loadCalendar(); });

function openDialog(id) { document.querySelector(id).showModal(); }
document.querySelector("#new-block").addEventListener("click", () => openDialog("#block-dialog"));
document.querySelector("#new-availability").addEventListener("click", () => openDialog("#availability-dialog"));
document.querySelector("#new-workshop").addEventListener("click", () => {
  const form = document.querySelector("#workshop-form"); form.reset(); delete form.dataset.existingImage;
  document.querySelector("#workshop-dialog-title").textContent = "Nuevo taller";
  document.querySelector("#workshop-save-button").innerHTML = "Crear taller <span>↗</span>";
  document.querySelector("#workshop-image-note").textContent = "Imagen opcional; JPG, PNG, WebP o AVIF, máximo 5 MB.";
  openDialog("#workshop-dialog");
});
document.querySelector("#new-rate").addEventListener("click", () => openDialog("#rate-dialog"));
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));

async function loadDashboard() {
  if (!supabase || !currentUser) return;
  setMessage("Cargando agenda…", status);
  await Promise.all([loadCalendar(), loadRequests(), loadWorkshops(), loadRates(), loadContentEditor(), loadAdminTeam(), loadNewsletterOverview()]);
  setMessage("", status);
}

async function loadCalendar() {
  if (!supabase || !currentUser) return;
  const year = monthCursor.getFullYear(), month = monthCursor.getMonth();
  const first = new Date(year, month, 1), last = new Date(year, month + 1, 0);
  document.querySelector("#month-label").textContent = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" }).format(first);
  const start = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  const end = new Date(year, month + 1, 7 - ((last.getDay() + 6) % 7));
  const from = start.toISOString(), to = end.toISOString();
  const [bookingRes, blockRes, availabilityRes, workshopRes] = await Promise.all([
    supabase.from("booking_requests").select("id,booking_type,title,starts_at,ends_at,status,places,customer_name").lt("starts_at", to).gt("ends_at", from).not("status", "in", "(rejected,expired,cancelled)"),
    supabase.from("calendar_blocks").select("id,title,starts_at,ends_at,block_type").lt("starts_at", to).gt("ends_at", from),
    supabase.from("calendar_availability").select("id,title,starts_at,ends_at").lt("starts_at", to).gt("ends_at", from),
    supabase.from("workshops").select("id,title,starts_at,ends_at,status").lt("starts_at", to).gt("ends_at", from).eq("status", "published")
  ]);
  const error = bookingRes.error || blockRes.error || availabilityRes.error || workshopRes.error;
  if (error) { setMessage("No se pudo cargar la agenda. Revisa la conexión y los permisos de la base de datos.", status); return; }
  const events = [
    ...bookingRes.data.map((item) => ({ ...item, kind: "booking", label: `${item.booking_type === "workshop" ? "Taller" : "Reserva"}: ${item.title || item.customer_name || "Solicitud"}`, className: `status-${item.status}` })),
    ...blockRes.data.map((item) => ({ ...item, kind: "block", label: item.title, className: "status-blocked" })),
    ...availabilityRes.data.map((item) => ({ ...item, kind: "availability", label: item.title, className: "status-available" })),
    ...workshopRes.data.map((item) => ({ ...item, kind: "workshop", label: `Taller: ${item.title}`, className: "status-confirmed" }))
  ];
  renderCalendar(events, start, end, month);
}

function renderCalendar(events, start, end, month) {
  const grid = document.querySelector("#calendar-grid");
  const weekdays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  const cells = weekdays.map((day) => `<div class="calendar-weekday" role="columnheader">${day}</div>`);
  const cursor = new Date(start);
  while (cursor <= end) {
    const day = new Date(cursor);
    const dayEvents = events.filter((event) => { const date = new Date(event.starts_at); return date.getFullYear() === day.getFullYear() && date.getMonth() === day.getMonth() && date.getDate() === day.getDate(); });
    const outside = day.getMonth() !== month, today = day.toDateString() === new Date().toDateString();
    cells.push(`<div class="calendar-cell${outside ? " is-outside" : ""}${today ? " is-today" : ""}" role="gridcell" aria-label="${escapeHtml(fmtDate(day, { weekday: "long", day: "numeric", month: "long" }))}"><span class="day-number">${day.getDate()}</span>${dayEvents.map((item) => item.kind === "availability" ? `<button class="calendar-event ${item.className}" data-delete-availability="${item.id}" title="Pulsa para retirar disponibilidad" type="button">${escapeHtml(item.label)}</button>` : `<span class="calendar-event ${item.className}" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>`).join("")}</div>`);
    cursor.setDate(cursor.getDate() + 1);
  }
  grid.innerHTML = cells.join("");
  grid.querySelectorAll("[data-delete-availability]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("¿Retirar esta franja de disponibilidad?")) return;
    const { error } = await supabase.from("calendar_availability").delete().eq("id", button.dataset.deleteAvailability);
    setMessage(error ? "No se pudo retirar la disponibilidad." : "Disponibilidad retirada.", status); await loadCalendar();
  }));
}

async function loadRequests() {
  const target = document.querySelector("#requests-list");
  await supabase.rpc("public_expire_overdue_booking_requests");
  const { data, error } = await supabase.from("booking_requests").select("id,booking_type,title,starts_at,ends_at,status,places,customer_name,customer_email,customer_phone,notes,created_at,deposit_amount,payment_deadline,payment_instructions,payment_url").order("created_at", { ascending: false }).limit(100);
  if (error) return target.innerHTML = `<p class="empty-state">No se pudieron consultar las solicitudes.</p>`;
  if (!data.length) return target.innerHTML = `<p class="empty-state">Aún no hay solicitudes. Cuando lleguen, aparecerán aquí.</p>`;
  const statuses = { pending_review: "Pendiente de revisión", awaiting_payment: "Esperando señal", confirmed: "Confirmada", rejected: "Rechazada", expired: "Plazo vencido", cancelled: "Cancelada", attended: "Realizada" };
  target.innerHTML = data.map((item) => `<article class="record-row"><div><h3>${escapeHtml(item.title || (item.booking_type === "workshop" ? "Solicitud de taller" : "Solicitud del espacio"))}</h3><p>${escapeHtml(item.customer_name)} · ${escapeHtml(fmtDate(item.starts_at))} · ${statuses[item.status] || escapeHtml(item.status)}${item.places ? ` · ${item.places} plazas` : ""}</p><p>${escapeHtml(item.customer_email)} · ${escapeHtml(item.customer_phone || "Sin teléfono")}</p>${item.status === "awaiting_payment" ? `<p>Señal: ${Number(item.deposit_amount).toFixed(2)} € · vence ${escapeHtml(fmtDate(item.payment_deadline, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</p>${item.payment_instructions ? `<p>Instrucciones enviadas: ${escapeHtml(item.payment_instructions)}</p>` : ""}${item.payment_url ? `<p><a href="${escapeHtml(item.payment_url)}" target="_blank" rel="noopener noreferrer">Abrir enlace de pago ↗</a></p>` : ""}` : ""}${item.notes ? `<p>${escapeHtml(item.notes)}</p>` : ""}</div><div class="record-actions">${item.status === "pending_review" ? `<button class="small-button positive" data-action="approve" data-id="${item.id}" type="button">Aceptar y enviar señal</button><button class="small-button danger" data-action="reject" data-id="${item.id}" type="button">Rechazar</button>` : item.status === "awaiting_payment" ? `<button class="small-button positive" data-action="payment_received" data-id="${item.id}" type="button">Marcar señal recibida</button>` : ""}</div></article>`).join("");
  target.querySelectorAll("[data-action]").forEach((button) => button.addEventListener("click", () => decideRequest(button.dataset.id, button.dataset.action)));
}

async function decideRequest(id, action) {
  const payload = { booking_id: id, decision: action };
  if (action === "approve") {
    const value = window.prompt("Importe de la señal para este caso (€):");
    if (value === null) return;
    const amount = Number(value.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) return setMessage("Indica una señal válida mayor que 0 €.", status);
    const instructions = window.prompt("Instrucciones para pagar la señal (por ejemplo, Bizum o transferencia). Puedes dejarlo vacío si vas a añadir un enlace de pago:");
    if (instructions === null) return;
    const paymentUrl = window.prompt("Enlace seguro HTTPS para pagar, si tienes uno. Si usarás las instrucciones anteriores, déjalo vacío:");
    if (paymentUrl === null) return;
    payload.deposit_amount = amount;
    payload.payment_instructions = instructions;
    payload.payment_url = paymentUrl;
  } else if (action === "reject" && !window.confirm("¿Rechazar esta solicitud y liberar la fecha o las plazas?")) return;
  else if (action === "payment_received" && !window.confirm("Confirma que has comprobado el ingreso de la señal.")) return;
  try {
    const result = await managementRequest("decide_booking", payload);
    setMessage(result.message, status);
    await Promise.all([loadRequests(), loadCalendar()]);
  } catch (error) { setMessage(error.message, status); }
}

async function loadWorkshops() {
  const target = document.querySelector("#workshops-list");
  const { data, error } = await supabase.from("workshops").select("id,title,description,starts_at,ends_at,capacity,age_range,indicative_price,image_url,status").order("starts_at", { ascending: true }).limit(100);
  if (error) return target.innerHTML = `<p class="empty-state">No se pudo cargar la programación.</p>`;
  target.innerHTML = data.length ? data.map((item) => `<article class="record-row"><div>${item.image_url ? `<img class="record-thumbnail" src="${escapeHtml(item.image_url)}" alt="">` : ""}<h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(fmtDate(item.starts_at, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }))} · ${item.capacity} plazas · ${escapeHtml(item.age_range || "Edad por definir")}</p><p>${item.indicative_price == null ? "Precio a consultar" : `${Number(item.indicative_price).toFixed(2)} € orientativos`} · ${escapeHtml(item.status)}</p>${item.description ? `<p>${escapeHtml(item.description)}</p>` : ""}</div><div class="record-actions"><button class="small-button" data-edit-workshop="${item.id}" type="button">Editar</button><button class="small-button" data-delete-workshop="${item.id}" type="button">Retirar</button></div></article>`).join("") : `<p class="empty-state">Todavía no hay talleres publicados.</p>`;
  target.querySelectorAll("[data-edit-workshop]").forEach((button) => button.addEventListener("click", () => {
    const item = data.find((workshop) => workshop.id === button.dataset.editWorkshop); if (!item) return;
    const form = document.querySelector("#workshop-form");
    form.elements.id.value = item.id; form.elements.title.value = item.title; form.elements.description.value = item.description || "";
    const start = new Date(item.starts_at); form.elements.starts_at.value = new Date(start.getTime() - start.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    form.elements.duration_minutes.value = Math.max(15, Math.round((new Date(item.ends_at) - start) / 60000));
    form.elements.capacity.value = item.capacity; form.elements.age_range.value = item.age_range || ""; form.elements.indicative_price.value = item.indicative_price ?? "";
    form.elements.image_file.value = ""; form.dataset.existingImage = item.image_url || "";
    document.querySelector("#workshop-dialog-title").textContent = "Editar taller"; document.querySelector("#workshop-save-button").innerHTML = "Guardar cambios <span>↗</span>";
    document.querySelector("#workshop-image-note").textContent = item.image_url ? "Hay una imagen guardada. Selecciona otra solo si quieres sustituirla." : "Imagen opcional; JPG, PNG, WebP o AVIF, máximo 5 MB.";
    openDialog("#workshop-dialog");
  }));
  target.querySelectorAll("[data-delete-workshop]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("¿Retirar este taller de la programación?")) return;
    const { error: updateError } = await supabase.from("workshops").update({ status: "cancelled" }).eq("id", button.dataset.deleteWorkshop);
    setMessage(updateError ? "No se pudo retirar el taller." : "Taller retirado.", status); await loadWorkshops(); await loadCalendar();
  }));
}

async function loadRates() {
  const target = document.querySelector("#rates-list");
  const { data, error } = await supabase.from("indicative_rates").select("id,label,amount,valid_from,note,is_active").order("valid_from", { ascending: false, nullsFirst: false });
  if (error) return target.innerHTML = `<p class="empty-state">No se pudieron cargar las tarifas.</p>`;
  target.innerHTML = data.length ? data.map((item) => `<article class="record-row"><div><h3>${escapeHtml(item.label)}</h3><p>${Number(item.amount).toFixed(2)} € orientativos${item.valid_from ? ` · desde ${escapeHtml(fmtDate(item.valid_from))}` : ""} · ${item.is_active ? "Activa" : "Archivada"}</p>${item.note ? `<p>${escapeHtml(item.note)}</p>` : ""}</div><div class="record-actions"><button class="small-button" data-toggle-rate="${item.id}" data-active="${item.is_active}" type="button">${item.is_active ? "Archivar" : "Reactivar"}</button></div></article>`).join("") : `<p class="empty-state">Aún no hay tarifas. Añádelas cuando Caleta confirme sus importes.</p>`;
  target.querySelectorAll("[data-toggle-rate]").forEach((button) => button.addEventListener("click", async () => {
    const { error: updateError } = await supabase.from("indicative_rates").update({ is_active: button.dataset.active !== "true" }).eq("id", button.dataset.toggleRate);
    setMessage(updateError ? "No se pudo actualizar la tarifa." : "Tarifa actualizada.", status); await loadRates();
  }));
}

async function saveDialogForm(event, table, values, done) {
  event.preventDefault();
  const { error } = await supabase.from(table).insert(values(new FormData(event.currentTarget)));
  if (error) return setMessage(error.code === "P0001" ? error.message : "No se pudo guardar. Revisa los campos y la conexión.", status);
  event.currentTarget.closest("dialog").close(); event.currentTarget.reset(); setMessage("Cambios guardados.", status); await done();
}
document.querySelector("#block-form").addEventListener("submit", (event) => saveDialogForm(event, "calendar_blocks", (form) => {
  const day = form.get("date"), period = form.get("period");
  const hours = period === "morning" ? ["09:30", "14:00"] : period === "afternoon" ? ["16:00", "21:30"] : ["09:30", "21:30"];
  return { title: form.get("title"), block_type: "admin", starts_at: new Date(`${day}T${hours[0]}:00`).toISOString(), ends_at: new Date(`${day}T${hours[1]}:00`).toISOString() };
}, loadCalendar));
document.querySelector("#availability-form").addEventListener("submit", (event) => saveDialogForm(event, "calendar_availability", (form) => {
  const day = form.get("date"), period = form.get("period");
  const hours = period === "morning" ? ["09:30", "14:00"] : period === "afternoon" ? ["16:00", "21:30"] : ["09:30", "21:30"];
  return { title: "Espacio disponible", starts_at: new Date(`${day}T${hours[0]}:00`).toISOString(), ends_at: new Date(`${day}T${hours[1]}:00`).toISOString() };
}, loadCalendar));
document.querySelector("#workshop-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, values = new FormData(form), imageFile = values.get("image_file");
  let imageUrl = form.dataset.existingImage || null;
  if (imageFile?.size) {
    if (!/^image\/(jpeg|png|webp|avif)$/.test(imageFile.type) || imageFile.size > 5 * 1024 * 1024) return setMessage("La imagen debe ser JPG, PNG, WebP o AVIF y pesar hasta 5 MB.", status);
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" })[imageFile.type];
    const path = `workshops/${crypto.randomUUID()}.${ext}`;
    const { error: uploadError } = await supabase.storage.from("caleta-content").upload(path, imageFile, { contentType: imageFile.type, cacheControl: "3600", upsert: false });
    if (uploadError) return setMessage("No se pudo subir la imagen del taller. Comprueba la migración de imágenes.", status);
    imageUrl = supabase.storage.from("caleta-content").getPublicUrl(path).data.publicUrl;
  }
  const start = new Date(values.get("starts_at"));
  const patch = { title: values.get("title"), description: values.get("description") || null, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + Number(values.get("duration_minutes")) * 60000).toISOString(), capacity: Number(values.get("capacity")), age_range: values.get("age_range") || null, indicative_price: values.get("indicative_price") ? Number(values.get("indicative_price")) : null, image_url: imageUrl, status: "published" };
  const id = values.get("id");
  const result = id ? await supabase.from("workshops").update(patch).eq("id", id) : await supabase.from("workshops").insert(patch);
  if (result.error) return setMessage(result.error.code === "P0001" ? result.error.message : "No se pudo guardar el taller. Revisa que sus datos sean válidos.", status);
  form.reset(); delete form.dataset.existingImage; form.closest("dialog").close();
  document.querySelector("#workshop-dialog-title").textContent = "Nuevo taller"; document.querySelector("#workshop-save-button").innerHTML = "Crear taller <span>↗</span>";
  setMessage(id ? "Taller actualizado." : "Taller creado y publicado.", status); await loadWorkshops(); await loadCalendar();
});
document.querySelector("#rate-form").addEventListener("submit", (event) => saveDialogForm(event, "indicative_rates", (form) => ({
  label: form.get("label"), amount: Number(form.get("amount")), valid_from: form.get("valid_from") || null, note: form.get("note") || null
}), loadRates));

async function loadContentEditor() {
  const saveStatus = document.querySelector("#content-save-status");
  const { data, error } = await supabase.from("site_content").select("content").eq("id", "homepage").maybeSingle();
  if (error) {
    const help = /does not exist|schema cache|42p01/i.test(error.message || "")
      ? "Falta aplicar la migración del editor visual en Supabase."
      : "Comprueba que tu cuenta conserva permisos de administración y que la migración del editor está aplicada.";
    document.querySelector("#content-fields").innerHTML = `<p class="empty-state">${escapeHtml(help)} <span>${escapeHtml(error.message || "")}</span></p>`;
    saveStatus.textContent = help;
    return;
  }
  saveStatus.textContent = "Los textos, imágenes y colores se guardan en la base de datos segura de Caleta.";
  contentDraft = data?.content || { copy: { es: {}, en: {} }, images: {} };
  contentDraft.copy ||= { es: {}, en: {} }; contentDraft.copy.es ||= {}; contentDraft.copy.en ||= {}; contentDraft.images ||= {};
  const groups = editorSections.map((section, index) => {
    const editors = copyFields.filter((field) => sectionForCopy[field.key] === section.id).map((field) => {
      const es = contentDraft.copy.es[field.key] ?? field.es;
      const en = contentDraft.copy.en[field.key] ?? field.en;
      const control = (locale, value) => field.type === "textarea"
        ? `<textarea name="${field.key}-${locale}" data-copy-key="${field.key}" data-locale="${locale}" rows="3" maxlength="600">${escapeHtml(value)}</textarea>`
        : `<input name="${field.key}-${locale}" data-copy-key="${field.key}" data-locale="${locale}" maxlength="600" value="${escapeHtml(value)}">`;
      return `<fieldset class="copy-editor"><legend>${escapeHtml(field.label)}</legend><label>Castellano${control("es", es)}</label><label>English${control("en", en)}</label></fieldset>`;
    }).join("");
    return `<section class="content-group${index === 0 ? " is-active" : ""}" data-content-group="${section.id}"><header class="content-group-heading"><h3>${escapeHtml(section.label)}</h3><p>Edita las versiones en ambos idiomas. La vista previa muestra el idioma seleccionado.</p></header><div class="copy-editor-grid">${editors}</div></section>`;
  }).join("");
  document.querySelector("#content-fields").innerHTML = groups;
  document.querySelector("#content-section-nav").innerHTML = editorSections.map((section, index) => `<button type="button" data-content-section="${section.id}" class="${index === 0 ? "is-active" : ""}">${escapeHtml(section.label)}</button>`).join("");
  document.querySelectorAll("[data-content-section]").forEach((button) => button.addEventListener("click", () => {
    document.querySelectorAll("[data-content-section]").forEach((item) => item.classList.toggle("is-active", item === button));
    document.querySelectorAll("[data-content-group]").forEach((item) => item.classList.toggle("is-active", item.dataset.contentGroup === button.dataset.contentSection));
  }));
  document.querySelector("#image-fields").innerHTML = imageFields.map((field) => {
    const url = contentDraft.images[field.key] || "";
    const previewUrl = resolveCaletaImage(field.key, url || field.defaultUrl) || "";
    return `<div class="image-editor-card"><strong>${escapeHtml(field.label)}</strong><div class="image-preview" data-image-preview="${field.key}">${previewUrl ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(field.alt)}">` : `<span>Imagen actual del diseño</span>`}</div><label class="upload-control">Seleccionar imagen<input type="file" accept="image/jpeg,image/png,image/webp,image/avif" data-upload-image="${field.key}"></label><button class="text-button clear-image" type="button" data-clear-image="${field.key}">Usar imagen original</button><p class="upload-status" data-upload-status="${field.key}" role="status"></p></div>`;
  }).join("");
  document.querySelector("#theme-fields").innerHTML = themeFields.map((field) => `<label class="theme-color-field">${escapeHtml(field.label)}<input type="color" name="theme-${field.key}" data-theme-key="${field.key}" value="${/^#[\da-f]{6}$/i.test(contentDraft.theme?.[field.key] || "") ? contentDraft.theme[field.key] : field.fallback}"></label>`).join("");
  document.querySelectorAll("[data-upload-image]").forEach((input) => input.addEventListener("change", () => uploadContentImage(input)));
  document.querySelectorAll("[data-clear-image]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.clearImage;
    const field = imageFields.find((item) => item.key === key);
    delete contentDraft.images[key];
    document.querySelector(`[data-image-preview="${key}"]`).innerHTML = field?.defaultUrl
      ? `<img src="${escapeHtml(field.defaultUrl)}" alt="${escapeHtml(field.alt)}">`
      : "<span>Se usará la imagen original del diseño</span>";
    document.querySelector(`[data-upload-status="${key}"]`).textContent = "Guarda los cambios para volver a la imagen original.";
    sendPreview();
  }));
  document.querySelector("#content-form").oninput = sendPreview;
  document.querySelectorAll("[data-theme-key]").forEach((field) => { field.oninput = sendPreview; });
  document.querySelector("#public-preview").onload = sendPreview;
  document.querySelector("#preview-language").onclick = togglePreviewLanguage;
  sendPreview();
}

function togglePreviewLanguage() {
  const button = document.querySelector("#preview-language");
  button.dataset.locale = button.dataset.locale === "en" ? "es" : "en";
  button.textContent = button.dataset.locale === "en" ? "Ver en español" : "Ver en inglés";
  sendPreview();
}

function sendPreview() {
  const frame = document.querySelector("#public-preview");
  if (!frame?.contentWindow) return;
  const copy = { es: {}, en: {} };
  document.querySelectorAll("[data-copy-key]").forEach((field) => { copy[field.dataset.locale][field.dataset.copyKey] = field.value; });
  const theme = {};
  document.querySelectorAll("[data-theme-key]").forEach((field) => { theme[field.dataset.themeKey] = field.value; });
  frame.contentWindow.postMessage({ type: "caleta-admin-preview", locale: document.querySelector("#preview-language").dataset.locale || "es", copy, images: contentDraft.images, theme }, location.origin);
}

async function uploadContentImage(input) {
  const file = input.files?.[0]; if (!file) return;
  const statusNode = document.querySelector(`[data-upload-status="${input.dataset.uploadImage}"]`);
  if (!/image\/(jpeg|png|webp|avif)/.test(file.type) || file.size > 5 * 1024 * 1024) {
    statusNode.textContent = "Elige JPG, PNG, WebP o AVIF de hasta 5 MB."; input.value = ""; return;
  }
  statusNode.textContent = "Subiendo imagen…"; input.disabled = true;
  const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" })[file.type];
  const path = `public/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from("caleta-content").upload(path, file, { contentType: file.type, cacheControl: "3600", upsert: false });
  input.disabled = false;
  if (error) { statusNode.textContent = "No se pudo subir. Comprueba que la migración esté aplicada."; return; }
  const { data: publicData } = supabase.storage.from("caleta-content").getPublicUrl(path);
  contentDraft.images[input.dataset.uploadImage] = publicData.publicUrl;
  document.querySelector(`[data-image-preview="${input.dataset.uploadImage}"]`).innerHTML = `<img src="${escapeHtml(publicData.publicUrl)}" alt="Vista previa">`;
  statusNode.textContent = "Imagen cargada. Guarda los cambios para publicarla.";
  sendPreview();
}

document.querySelector("#content-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) return;
  const copy = { es: {}, en: {} };
  document.querySelectorAll("[data-copy-key]").forEach((field) => { copy[field.dataset.locale][field.dataset.copyKey] = field.value.trim(); });
  const theme = {};
  document.querySelectorAll("[data-theme-key]").forEach((field) => { theme[field.dataset.themeKey] = field.value; });
  for (const locale of ["es", "en"]) {
    if (copy[locale].instagramUrl && !/^https:\/\/www\.instagram\.com\/[\w.]+\/?$/i.test(copy[locale].instagramUrl)) return setMessage("El enlace de Instagram debe ser una dirección válida de instagram.com.", status);
  }
  const saveStatus = document.querySelector("#content-save-status"), button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true; saveStatus.textContent = "Guardando cambios…";
  const { error } = await supabase.from("site_content").upsert({ id: "homepage", content: { copy, images: contentDraft.images, theme } }, { onConflict: "id" });
  button.disabled = false;
  saveStatus.textContent = error ? `No se pudieron guardar los cambios: ${error.message}` : "Cambios guardados. La página pública ya puede mostrarlos.";
  setMessage(error ? "No se guardaron los cambios de contenido." : "Contenido de la web guardado.", status);
});

async function managementRequest(action, payload = {}) {
  const { data, error } = await supabase.functions.invoke("caleta-management", { body: { action, ...payload } });
  if (error) {
    let details = data?.error;
    let reference = data?.reference;
    const response = error.context;
    if (!details && response && typeof response.clone === "function") {
      try {
        const body = await response.clone().json();
        details = body?.error;
        reference = body?.reference;
      } catch { /* La respuesta puede no incluir un cuerpo JSON. */ }
    }
    throw new Error(`${details || "No se pudo conectar con la gestión segura. Comprueba que la función esté desplegada."}${reference ? ` (referencia: ${reference})` : ""}`);
  }
  if (data?.error) throw new Error(`${data.error}${data.reference ? ` (referencia: ${data.reference})` : ""}`);
  return data;
}

async function loadAdminTeam() {
  const target = document.querySelector("#admin-users-list");
  const emailStatus = document.querySelector("#team-email-status");
  const createForm = document.querySelector("#create-admin-form");
  const existingForm = document.querySelector("#add-existing-admin-form");
  createForm.classList.add("is-hidden"); existingForm.classList.add("is-hidden");
  try {
    const { admins, currentRole, directAdminCreationAvailable } = await managementRequest("list_admins");
    createForm.classList.toggle("is-hidden", currentRole !== "owner" || directAdminCreationAvailable !== true);
    existingForm.classList.toggle("is-hidden", currentRole !== "owner");
    emailStatus.textContent = currentRole !== "owner"
      ? "La gestión de usuarios está reservada a la cuenta titular de Caleta."
      : directAdminCreationAvailable === true
        ? "Puedes crear accesos o añadir cuentas confirmadas. Comparte las credenciales nuevas por un canal privado."
        : "La creación directa está preparada, pero falta actualizar la función segura de Supabase. Mientras tanto, puedes añadir una cuenta que ya exista y tenga el correo confirmado.";
    target.innerHTML = admins.length ? admins.map((admin) => `<article class="record-row"><div><h3>${escapeHtml(admin.email)}</h3><p>${admin.role === "owner" ? "Titular" : "Administradora"} · acceso creado ${escapeHtml(fmtDate(admin.created_at))}${admin.last_sign_in_at ? ` · última entrada ${escapeHtml(fmtDate(admin.last_sign_in_at))}` : " · aún no ha iniciado sesión"}</p></div><div class="record-actions">${admin.role === "owner" ? `<span class="admin-owner-tag">Titular</span>` : currentRole === "owner" ? `<button class="small-button danger" data-remove-admin="${admin.id}" type="button">Retirar acceso</button>` : ""}</div></article>`).join("") : `<p class="empty-state">Aún no hay administradores.</p>`;
    target.querySelectorAll("[data-remove-admin]").forEach((button) => button.addEventListener("click", async () => {
      if (!confirm("¿Retirar el acceso de administración a esta persona? Su cuenta seguirá existiendo, pero ya no podrá editar Caleta.")) return;
      try { const result = await managementRequest("remove_admin", { user_id: button.dataset.removeAdmin }); setMessage(result.message, status); await loadAdminTeam(); }
      catch (error) { setMessage(error.message, status); }
    }));
  } catch (error) {
    target.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
    emailStatus.textContent = "No se pudo cargar la gestión del equipo. Comprueba que la función segura esté desplegada y que la migración esté aplicada.";
  }
}

document.querySelector("#create-admin-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector("button[type=submit]");
  const emailStatus = document.querySelector("#team-email-status");
  const payload = { email: form.elements.email.value, email_confirmation: form.elements.email_confirmation.value, password: form.elements.password.value };
  if (payload.email.trim().toLowerCase() !== payload.email_confirmation.trim().toLowerCase()) {
    emailStatus.textContent = "Los correos no coinciden. Revísalos antes de crear la cuenta.";
    return;
  }
  if (payload.password.length < 12) {
    emailStatus.textContent = "La contraseña debe tener al menos 12 caracteres.";
    return;
  }
  button.disabled = true; emailStatus.textContent = "Creando cuenta segura…";
  try {
    const result = await managementRequest("create_admin", payload);
    form.reset();
    await loadAdminTeam();
    emailStatus.textContent = result.message;
    setMessage(result.message, status);
  } catch (error) {
    emailStatus.textContent = error.message;
    setMessage(error.message, status);
  } finally { button.disabled = false; }
});

document.querySelector("#add-existing-admin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector("button[type=submit]"), emailStatus = document.querySelector("#team-email-status");
  button.disabled = true; emailStatus.textContent = "Comprobando la cuenta…";
  try {
    const result = await managementRequest("invite_admin", { email: form.elements.email.value });
    form.reset(); await loadAdminTeam(); emailStatus.textContent = result.message; setMessage(result.message, status);
  } catch (error) {
    emailStatus.textContent = error.message; setMessage(error.message, status);
  } finally { button.disabled = false; }
});

async function loadNewsletterOverview() {
  const subscriberList = document.querySelector("#newsletter-subscribers-list");
  try {
    const data = await managementRequest("newsletter_overview");
    const sendButton = document.querySelector("#newsletter-send-button");
    const emailStatus = document.querySelector("#newsletter-email-status");
    sendButton.disabled = !data.emailConfigured;
    emailStatus.textContent = data.emailConfigured
      ? "Resend está conectado. El envío solo incluye suscripciones confirmadas; todavía falta activar el formulario público de suscripción."
      : "Resend aún no está configurado. No se enviarán correos; las solicitudes de reserva no se incorporan a esta lista.";
    document.querySelector("#newsletter-active-count").textContent = data.active;
    document.querySelector("#newsletter-pending-count").textContent = data.pending;
    subscriberList.innerHTML = data.subscribers.length ? data.subscribers.map((item) => `<article class="record-row"><div><h3>${escapeHtml(item.email)}</h3><p>${item.status === "active" ? "Consentimiento confirmado" : "Pendiente de confirmar"} · solicitud ${escapeHtml(fmtDate(item.consented_at))}${item.confirmed_at ? ` · confirmado ${escapeHtml(fmtDate(item.confirmed_at))}` : ""}</p></div></article>`).join("") : `<p class="empty-state">La lista está vacía. Solo se añadirán direcciones cuando la persona se apunte y confirme su correo.</p>`;
    const campaigns = document.querySelector("#newsletter-campaigns-list");
    campaigns.innerHTML = data.campaigns.length ? data.campaigns.map((item) => `<article class="record-row"><div><h3>${escapeHtml(item.subject)}</h3><p>${escapeHtml(item.status)} · ${item.sent_count}/${item.recipient_count} enviados · ${item.failed_count} con error${item.created_at ? ` · ${escapeHtml(fmtDate(item.created_at))}` : ""}</p></div></article>`).join("") : `<p class="empty-state">Todavía no se han enviado noticias.</p>`;
  } catch (error) {
    subscriberList.innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
    document.querySelector("#newsletter-send-button").disabled = true;
    document.querySelector("#newsletter-email-status").textContent = "La gestión de noticias requiere desplegar la función segura y aplicar la migración.";
  }
}

document.querySelector("#newsletter-campaign-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector("button[type=submit]"), count = Number(document.querySelector("#newsletter-active-count").textContent);
  if (!count || !confirm(`Se enviará este correo a ${count} personas que confirmaron su consentimiento. ¿Continuar?`)) return;
  button.disabled = true; setMessage("Preparando el envío seguro…", status);
  try { const result = await managementRequest("send_campaign", { subject: form.elements.subject.value, body: form.elements.body.value }); setMessage(result.message, status); if (result.ok) form.reset(); await loadNewsletterOverview(); }
  catch (error) { setMessage(error.message, status); }
  button.disabled = false;
});

document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }));
if (!configured) setMessage("El panel está listo, pero aún no se ha conectado la base de datos segura. No se guardan datos aquí.");
else {
  if (initialAuthError) {
    showLogin();
    setMessage(recoveryLinkErrorMessage());
    clearAuthCallbackUrl();
  }
  supabase.auth.getSession().then(({ data: { session } }) => {
    if (initialAuthError) return showLogin();
    if (!session) return;
    if (recoveryInProgress || recoveryRequested || inviteRequested) {
      recoveryInProgress = true; recoveryRequested = false; inviteRequested = false;
      clearAuthCallbackUrl();
      showRecovery();
      return;
    }
    showDashboard(session.user);
  });
}
