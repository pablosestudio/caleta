import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";

const root = document.querySelector("#public-calendar-grid");
if (root) {
  const config = window.CALETA_SUPABASE || {};
  const nowParts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit" }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  const month = new Date(Number(nowParts.year), Number(nowParts.month) - 1, 15, 12);
  let options = [];
  let selectedDate = "";
  let selectedItem = null;
  let loadSequence = 0;
  let submissionKey = crypto.randomUUID();
  const label = document.querySelector("#public-month-label");
  const message = document.querySelector("#public-calendar-message");
  const dayOptions = document.querySelector("#public-day-options");
  const form = document.querySelector("#booking-form");
  const dateField = form.elements.namedItem("date");
  const typeField = form.querySelector("#booking-type");
  const timeField = form.elements.namedItem("time");
  const itemField = form.elements.namedItem("item_id");
  const client = config.url && config.publishableKey ? createClient(config.url, config.publishableKey) : null;
  const english = () => document.documentElement.lang === "en";
  const copy = (es, en) => english() ? en : es;
  const todayParts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  dateField.min = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;

  document.querySelector("#public-prev").addEventListener("click", () => { month.setMonth(month.getMonth() - 1); load(); });
  document.querySelector("#public-next").addEventListener("click", () => { month.setMonth(month.getMonth() + 1); load(); });
  dateField.addEventListener("change", () => {
    selectedItem = null; itemField.value = ""; selectedDate = dateField.value;
    render(); showOptions(selectedDate);
  });
  typeField.addEventListener("change", clearSelectedItem);
  timeField.addEventListener("change", clearSelectedItem);
  form.addEventListener("input", () => { submissionKey = crypto.randomUUID(); });
  form.addEventListener("change", () => { submissionKey = crypto.randomUUID(); });
  document.querySelector(".language-toggle")?.addEventListener("click", () => window.setTimeout(load, 0));
  function clearSelectedItem() { selectedItem = null; itemField.value = ""; }
  function dateKey(year, monthIndex, day) {
    return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
  }
  async function load() {
    const requestSequence = ++loadSequence;
    const year = month.getFullYear(), monthIndex = month.getMonth();
    label.textContent = new Intl.DateTimeFormat(english() ? "en-GB" : "es-ES", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, monthIndex, 15, 12)));
    if (!client) {
      options = []; message.textContent = copy("El calendario todavía no está conectado. Contacta con Caleta por teléfono o Instagram.", "The calendar is not connected yet. Contact Caleta by phone or Instagram."); render(); return false;
    }
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const from = dateKey(year, monthIndex, 1), to = dateKey(year, monthIndex, daysInMonth + 1);
    message.textContent = copy("Consultando disponibilidad…", "Checking availability…");
    let data, error;
    try {
      await client.rpc("public_expire_overdue_booking_requests");
      ({ data, error } = await client.rpc("public_calendar_options", { p_from: from, p_to: to }));
    } catch { error = true; }
    if (requestSequence !== loadSequence) return false;
    if (error) {
      options = []; message.textContent = copy("No se ha podido consultar la disponibilidad. Escríbenos y te ayudaremos.", "Availability could not be loaded. Contact Caleta and we will help.");
    } else {
      options = data || [];
      message.textContent = options.length ? copy("Selecciona un día para consultar horarios o talleres disponibles.", "Choose a day to see available times or workshops.") : copy("Todavía no hay fechas disponibles publicadas para este mes. Contacta con Caleta.", "No dates have been published for this month yet. Contact Caleta.");
    }
    render();
    if (selectedDate) showOptions(selectedDate);
    return !error;
  }
  function render() {
    const weekdays = ["L", "M", "X", "J", "V", "S", "D"];
    const year = month.getFullYear(), monthIndex = month.getMonth();
    const offset = (new Date(Date.UTC(year, monthIndex, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const cells = weekdays.map((day) => `<span aria-hidden="true">${day}</span>`);
    for (let i = 0; i < offset; i++) cells.push(`<button type="button" disabled aria-hidden="true"></button>`);
    for (let day = 1; day <= daysInMonth; day++) {
      const key = dateKey(year, monthIndex, day);
      const available = options.some((item) => item.date === key && item.available);
      const disabled = !available || key < dateField.min;
      cells.push(`<button type="button" data-date="${key}" class="${available ? "has-availability" : ""}${key === selectedDate ? " is-selected" : ""}" ${disabled ? "disabled" : ""} aria-label="${day}${available ? ", disponible" : ", no disponible"}">${day}</button>`);
    }
    root.innerHTML = cells.join("");
    root.querySelectorAll("[data-date]:not(:disabled)").forEach((button) => button.addEventListener("click", () => {
      selectedItem = null; itemField.value = "";
      selectedDate = button.dataset.date; dateField.value = selectedDate;
      render(); showOptions(selectedDate);
    }));
  }
  function showOptions(date) {
    const rows = options.filter((item) => item.date === date && item.available);
    dayOptions.replaceChildren(...rows.map((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.item_type === "workshop"
        ? copy(`Taller: ${item.label} · ${item.remaining_places} plazas`, `Workshop: ${item.label} · ${item.remaining_places} places`)
        : copy(`Espacio · ${item.label}`, `Space · ${item.label}`);
      button.addEventListener("click", () => selectItem(item));
      return button;
    }));
  }
  function selectItem(item) {
    selectedItem = item;
    typeField.value = item.item_type;
    typeField.dispatchEvent(new Event("change", { bubbles: true }));
    dateField.value = item.date;
    selectedDate = item.date;
    if (item.item_type === "workshop") {
      const value = `workshop:${item.item_id}`;
      let workshopOption = timeField.querySelector(`[value="${CSS.escape(value)}"]`);
      if (!workshopOption) { workshopOption = document.createElement("option"); workshopOption.value = value; timeField.append(workshopOption); }
      workshopOption.textContent = `${item.label} · ${new Intl.DateTimeFormat(english() ? "en-GB" : "es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }).format(new Date(item.starts_at))}`;
      timeField.value = value;
    } else timeField.value = item.period;
    selectedItem = item;
    itemField.value = item.item_id;
    render();
    message.textContent = item.item_type === "workshop"
      ? copy(`Has seleccionado ${item.label}. Indica cuántas plazas quieres solicitar.`, `You selected ${item.label}. Choose how many places you need.`)
      : copy(`Has seleccionado ${item.label}. Caleta confirmará la solicitud.`, `You selected ${item.label}. Caleta will review your request.`);
  }

  window.CALETA_SELECT_WORKSHOP = async (itemId, startsAt) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(startsAt)).map((part) => [part.type, part.value]));
    selectedDate = `${parts.year}-${parts.month}-${parts.day}`;
    dateField.value = selectedDate;
    typeField.value = "workshop";
    typeField.dispatchEvent(new Event("change", { bubbles: true }));
    month.set(Number(parts.year), Number(parts.month) - 1, 15);
    await load();
    const item = options.find((option) => option.item_id === itemId && option.item_type === "workshop" && option.available);
    if (item) selectItem(item);
    else message.textContent = copy("Ese taller ya no tiene plazas disponibles. Actualiza la página o consulta con Caleta.", "That workshop no longer has places available. Refresh the page or contact Caleta.");
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const response = document.querySelector("#form-response");
    const submit = form.querySelector('[type="submit"]');
    if (!client) { response.textContent = copy("No se pudo conectar con el calendario. Contacta con Caleta por teléfono o Instagram.", "Could not connect to the calendar. Contact Caleta by phone or Instagram."); return; }
    if (!selectedItem || selectedItem.item_id !== itemField.value || selectedItem.date !== dateField.value || selectedItem.item_type !== typeField.value) {
      response.textContent = copy("Selecciona primero una fecha y una opción disponible en el calendario.", "Choose an available date and time from the calendar first.");
      message.textContent = response.textContent;
      return;
    }
    if (!form.reportValidity()) return;
    submit.disabled = true;
    response.classList.remove("is-success");
    response.textContent = copy("Enviando la solicitud…", "Sending your request…");
    const data = new FormData(form);
    try {
      const { data: result, error } = await client.functions.invoke("caleta-booking", { body: {
        item_type: selectedItem.item_type,
        item_id: selectedItem.item_id,
        places: selectedItem.item_type === "workshop" ? Number(data.get("places")) : 1,
        customer_name: data.get("name"),
        customer_email: data.get("email"),
        customer_phone: data.get("phone"),
        notes: data.get("notes"),
        privacy_consent: form.querySelector('[name="privacy_consent"]').checked,
        submission_key: submissionKey,
      } });
      if (error || !result?.ok) {
        let detail = result?.error;
        if (!detail && error?.context?.json) detail = (await error.context.json().catch(() => ({}))).error;
        throw new Error(detail || copy("No se pudo enviar. Revisa la conexión e inténtalo de nuevo.", "Could not send your request. Check your connection and try again."));
      }
      response.textContent = result.notified
        ? copy("Solicitud enviada. Caleta la revisará y te responderá por correo. La fecha o las plazas quedan retenidas hasta que Caleta acepte o rechace.", "Request sent. Caleta will review it and reply by email. The date or places are held until Caleta accepts or rejects it.")
        : copy("Solicitud guardada, pero no se pudo enviar el aviso por correo a Caleta. Si necesitas confirmación, contacta también por teléfono o Instagram.", "Your request was saved, but Caleta could not be notified by email. Please also contact Caleta by phone or Instagram.");
      response.classList.add("is-success");
      form.reset();
      submissionKey = crypto.randomUUID();
      selectedItem = null; selectedDate = "";
      render(); dayOptions.replaceChildren();
      await load();
    } catch (error) {
      response.textContent = error.message || copy("No se pudo enviar la solicitud. Contacta con Caleta.", "Could not send your request. Contact Caleta.");
    } finally { submit.disabled = false; }
  });

  load();
}
