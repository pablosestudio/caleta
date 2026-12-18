-- Secure public reservation intake. Customer data stays private in booking_requests.
alter table public.booking_requests
  add column if not exists submission_key uuid,
  add column if not exists notification_sent_at timestamptz,
  add column if not exists payment_instructions text,
  add column if not exists payment_url text;
create unique index if not exists booking_requests_submission_key_idx
  on public.booking_requests (submission_key) where submission_key is not null;

update public.site_content
   set content = jsonb_set(content, '{copy,es,privacyNote}', to_jsonb('Tus datos se utilizan únicamente para revisar y responder a esta solicitud de reserva. No se añaden a la lista de noticias. Contacta con Caleta si necesitas más información sobre tus datos.'::text), true)
 where content #>> '{copy,es,privacyNote}' = 'La política de privacidad completa se publicará antes de activar la recogida de solicitudes. Este formulario es solo una demostración y no envía ni guarda datos.';
update public.site_content
   set content = jsonb_set(content, '{copy,en,privacyNote}', to_jsonb('Your details are used only to review and respond to this reservation request. They are not added to the news mailing list. Contact Caleta if you need more information about your data.'::text), true)
 where content #>> '{copy,en,privacyNote}' = 'The full privacy notice will be published before enquiry submissions are enabled. This form is a demo only and does not send or save data.';

create or replace function public.guard_caleta_schedule_conflicts()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  starts_at_value timestamptz;
  ends_at_value timestamptz;
begin
  if not pg_try_advisory_xact_lock(93642, 1) then
    raise exception using errcode = 'P0001', message = 'El calendario se está actualizando. Espera un momento y vuelve a intentarlo.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  starts_at_value := new.starts_at;
  ends_at_value := new.ends_at;

  if tg_table_name = 'calendar_availability' then
    if starts_at_value <= now() then raise exception using errcode = 'P0001', message = 'La disponibilidad debe empezar en el futuro.'; end if;
    if exists (select 1 from public.booking_requests b where b.booking_type = 'space' and b.status in ('pending_review','awaiting_payment','confirmed') and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
      raise exception using errcode = 'P0001', message = 'No puedes publicar una franja ocupada por una solicitud o reserva.';
    end if;
    if exists (select 1 from public.workshops w where w.status = 'published' and tstzrange(w.starts_at,w.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
      raise exception using errcode = 'P0001', message = 'Ese horario está ocupado por un taller publicado.';
    end if;
  elsif tg_table_name = 'calendar_blocks' then
    if exists (select 1 from public.booking_requests b where b.booking_type = 'space' and b.status in ('pending_review','awaiting_payment','confirmed') and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
      raise exception using errcode = 'P0001', message = 'No puedes bloquear una fecha retenida por una solicitud o reserva.';
    end if;
    if exists (select 1 from public.workshops w where w.status = 'published' and tstzrange(w.starts_at,w.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
      raise exception using errcode = 'P0001', message = 'No puedes bloquear el horario de un taller publicado.';
    end if;
  elsif tg_table_name = 'workshops' then
    if new.status = 'published' then
      if starts_at_value <= now() then raise exception using errcode = 'P0001', message = 'Un taller publicado debe empezar en el futuro.'; end if;
      if exists (select 1 from public.calendar_blocks c where tstzrange(c.starts_at,c.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
        raise exception using errcode = 'P0001', message = 'Ese horario está bloqueado en el calendario.';
      end if;
      if exists (select 1 from public.calendar_availability a where tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
        raise exception using errcode = 'P0001', message = 'Retira primero la disponibilidad del espacio para publicar este taller.';
      end if;
      if exists (select 1 from public.booking_requests b where b.booking_type = 'space' and b.status in ('pending_review','awaiting_payment','confirmed') and tstzrange(b.starts_at,b.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
        raise exception using errcode = 'P0001', message = 'Ese horario está retenido por una solicitud o reserva del espacio.';
      end if;
      if exists (select 1 from public.workshops w where w.id is distinct from new.id and w.status = 'published' and tstzrange(w.starts_at,w.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
        raise exception using errcode = 'P0001', message = 'Ya hay otro taller publicado en ese horario.';
      end if;
    elsif tg_op = 'UPDATE' and old.status = 'published' and new.status <> 'published' and exists (
      select 1 from public.booking_requests b where b.workshop_id = new.id and b.status in ('pending_review','awaiting_payment','confirmed')
    ) then
      raise exception using errcode = 'P0001', message = 'Gestiona primero las solicitudes activas del taller antes de retirarlo.';
    end if;
  elsif tg_table_name = 'booking_requests' and new.status in ('pending_review','awaiting_payment','confirmed') then
    if new.booking_type = 'space' then
      if not exists (select 1 from public.calendar_availability a where a.starts_at <= starts_at_value and a.ends_at >= ends_at_value) then
        raise exception using errcode = 'P0001', message = 'El horario ya no figura como disponible en el calendario.';
      end if;
      if exists (select 1 from public.calendar_blocks c where tstzrange(c.starts_at,c.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)'))
         or exists (select 1 from public.workshops w where w.status = 'published' and tstzrange(w.starts_at,w.ends_at,'[)') && tstzrange(starts_at_value,ends_at_value,'[)')) then
        raise exception using errcode = 'P0001', message = 'Ese horario ya está ocupado.';
      end if;
    elsif new.booking_type = 'workshop' and not exists (
      select 1 from public.workshops w where w.id = new.workshop_id and w.status = 'published'
        and w.starts_at = starts_at_value and w.ends_at = ends_at_value
    ) then
      raise exception using errcode = 'P0001', message = 'El taller ya no está publicado en ese horario.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists calendar_availability_schedule_guard on public.calendar_availability;
create trigger calendar_availability_schedule_guard before insert or update on public.calendar_availability
  for each row execute function public.guard_caleta_schedule_conflicts();
drop trigger if exists calendar_blocks_schedule_guard on public.calendar_blocks;
create trigger calendar_blocks_schedule_guard before insert or update on public.calendar_blocks
  for each row execute function public.guard_caleta_schedule_conflicts();
drop trigger if exists workshops_schedule_guard on public.workshops;
create trigger workshops_schedule_guard before insert or update on public.workshops
  for each row execute function public.guard_caleta_schedule_conflicts();
drop trigger if exists booking_requests_schedule_guard on public.booking_requests;
create trigger booking_requests_schedule_guard before insert or update on public.booking_requests
  for each row execute function public.guard_caleta_schedule_conflicts();
revoke all on function public.guard_caleta_schedule_conflicts() from public, anon, authenticated;

create or replace function public.public_expire_overdue_booking_requests()
returns integer
language plpgsql security definer set search_path = '' as $$
declare expired_count integer;
begin
  update public.booking_requests
     set status = 'expired'
   where status = 'awaiting_payment'
     and payment_deadline is not null
     and payment_deadline <= now();
  get diagnostics expired_count = row_count;
  return expired_count;
end;
$$;
revoke all on function public.public_expire_overdue_booking_requests() from public;
grant execute on function public.public_expire_overdue_booking_requests() to anon, authenticated;

create or replace function public.public_create_booking_request(
  p_item_type text,
  p_item_id uuid,
  p_places integer,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_notes text,
  p_privacy_consent boolean,
  p_submission_key uuid
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  request_id uuid;
  item_title text;
  item_start timestamptz;
  item_end timestamptz;
  item_capacity integer;
  occupied_places integer;
  normalized_email text := lower(trim(coalesce(p_customer_email, '')));
  booking_kind text;
begin
  if p_item_type is null or p_item_type not in ('space', 'workshop') then
    raise exception using errcode = '22023', message = 'Selecciona un horario disponible del calendario.';
  end if;
  if p_item_id is null then raise exception using errcode = '22023', message = 'El horario seleccionado ya no está disponible.'; end if;
  if p_places is null or p_places < 1 or p_places > 20 then raise exception using errcode = '22023', message = 'Indica un número de plazas válido (1–20).'; end if;
  if length(trim(coalesce(p_customer_name, ''))) not between 2 and 160 then raise exception using errcode = '22023', message = 'Revisa el nombre indicado.'; end if;
  if length(normalized_email) > 254 or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception using errcode = '22023', message = 'Revisa el correo electrónico.'; end if;
  if length(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g')) not between 7 and 20 then raise exception using errcode = '22023', message = 'Revisa el teléfono indicado.'; end if;
  if length(coalesce(p_notes, '')) > 1200 then raise exception using errcode = '22023', message = 'La nota debe tener como máximo 1.200 caracteres.'; end if;
  if p_privacy_consent is distinct from true then raise exception using errcode = '22023', message = 'Acepta el aviso de privacidad para enviar la solicitud.'; end if;
  if p_submission_key is null then raise exception using errcode = '22023', message = 'No se pudo identificar la solicitud. Actualiza la página e inténtalo de nuevo.'; end if;

  perform pg_advisory_xact_lock(hashtext(normalized_email), 773412);
  select b.id into request_id from public.booking_requests b where b.submission_key = p_submission_key;
  if found then return request_id; end if;
  perform pg_advisory_xact_lock(93642, 1);
  perform public.public_expire_overdue_booking_requests();
  if (select count(*) from public.booking_requests b where lower(b.customer_email) = normalized_email and b.created_at > now() - interval '15 minutes') >= 3 then
    raise exception using errcode = 'P0001', message = 'Ya has enviado varias solicitudes. Espera unos minutos o contacta con Caleta.';
  end if;

  if p_item_type = 'space' then
    booking_kind := 'space';
    select a.title, a.starts_at, a.ends_at
      into item_title, item_start, item_end
      from public.calendar_availability a
     where a.id = p_item_id
       and a.starts_at > now()
       and (a.starts_at at time zone 'Europe/Madrid')::date >= (now() at time zone 'Europe/Madrid')::date;
    if not found then raise exception using errcode = 'P0001', message = 'Ese horario ya no está disponible. Actualiza el calendario y selecciona otro.'; end if;
    if exists (select 1 from public.calendar_blocks c where tstzrange(c.starts_at,c.ends_at,'[)') && tstzrange(item_start,item_end,'[)'))
       or exists (select 1 from public.workshops w where w.status = 'published' and tstzrange(w.starts_at,w.ends_at,'[)') && tstzrange(item_start,item_end,'[)')) then
      raise exception using errcode = 'P0001', message = 'Ese horario ya no está disponible. Actualiza el calendario y selecciona otro.';
    end if;
    p_places := 1;
  else
    booking_kind := 'workshop';
    select w.title, w.starts_at, w.ends_at, w.capacity
      into item_title, item_start, item_end, item_capacity
      from public.workshops w
     where w.id = p_item_id and w.status = 'published' and w.starts_at > now()
     for update;
    if not found then raise exception using errcode = 'P0001', message = 'Ese taller ya no está disponible. Actualiza el calendario y selecciona otro.'; end if;
    select coalesce(sum(b.places), 0)::integer into occupied_places
      from public.booking_requests b
     where b.workshop_id = p_item_id and b.status in ('pending_review','awaiting_payment','confirmed');
    if occupied_places + p_places > item_capacity then raise exception using errcode = 'P0001', message = 'Quedan menos plazas de las solicitadas. Actualiza el calendario.'; end if;
  end if;

  insert into public.booking_requests (
    booking_type, workshop_id, title, starts_at, ends_at, places,
    customer_name, customer_email, customer_phone, notes, status, privacy_consent_at, submission_key
  ) values (
    booking_kind, case when booking_kind = 'workshop' then p_item_id else null end,
    item_title, item_start, item_end, p_places,
    trim(p_customer_name), normalized_email, trim(p_customer_phone), nullif(trim(coalesce(p_notes,'')), ''),
    'pending_review', now(), p_submission_key
  ) returning id into request_id;
  return request_id;
exception
  when unique_violation then
    select b.id into request_id from public.booking_requests b where b.submission_key = p_submission_key;
    if found then return request_id; end if;
    raise;
  when exclusion_violation then raise exception using errcode = 'P0001', message = 'El horario acaba de ocuparse. Actualiza el calendario y selecciona otra fecha.';
end;
$$;
revoke all on function public.public_create_booking_request(text,uuid,integer,text,text,text,text,boolean,uuid) from public;
grant execute on function public.public_create_booking_request(text,uuid,integer,text,text,text,text,boolean,uuid) to anon, authenticated;

comment on function public.public_create_booking_request(text,uuid,integer,text,text,text,text,boolean,uuid)
  is 'Validated public reservation intake; returns only the new request ID and never grants public table access.';
