# Espacio Caleta

Web de presentación y solicitud de reservas para Espacio Caleta, Nou Nazareth (San Juan de Alicante).

## Funcionamiento de las reservas

- El calendario público muestra únicamente las franjas de espacio y los talleres que Caleta publique.
- La persona elige una opción del calendario, indica sus datos y envía una solicitud. El backend vuelve a comprobar la disponibilidad y retiene la fecha o las plazas mientras la solicitud está pendiente.
- Las solicitudes guardan los datos en `booking_requests`, una tabla protegida por RLS y accesible desde el panel de administración.
- La administración puede aceptar o rechazar. Al aceptar, fija una señal para ese caso e indica instrucciones de pago o un enlace seguro. La persona recibe el correo y dispone de 24 horas.
- Caleta comprueba manualmente el ingreso y marca la señal como recibida en el panel. No hay una pasarela ni confirmación bancaria automática conectada todavía.
- Los vencimientos se actualizan cuando se consulta el calendario o la bandeja del panel. No hay una tarea programada externa.
- El formulario solo completa el flujo cuando se aplica la migración `202612140001_booking_intake.sql` y se despliegan las funciones `caleta-booking` y `caleta-management`. La función de gestión de reservas requiere Resend para enviar mensajes.

## Requisitos para activar

1. Aplicar las migraciones existentes en orden y después `supabase/migrations/202612140001_booking_intake.sql` en Supabase SQL Editor.
2. Configurar como secretos de Edge Functions `RESEND_API_KEY`, `RESEND_FROM_EMAIL` y `CALETA_SITE_URL`.
3. Desplegar ambas funciones con Supabase CLI desde la raíz del proyecto:

   ```powershell
   npx --yes supabase@latest functions deploy caleta-management --project-ref ifsrblhfxcxinhznvcwu --use-api
   npx --yes supabase@latest functions deploy caleta-booking --project-ref ifsrblhfxcxinhznvcwu --use-api
   ```

4. Publicar franjas y talleres disponibles desde `/admin.html`.
5. Completar y revisar el aviso de privacidad de Caleta antes de recopilar datos reales.

## Otras secciones

- Diseño adaptable con castellano e inglés, contenido editable, imágenes, tarifas orientativas y acceso privado de administración.
- Las noticias por correo solo se envían a suscripciones confirmadas; no se incorporan automáticamente las direcciones de las reservas.
- No guardar contraseñas, claves privadas ni datos de pago en el repositorio.

Consulta [supabase/SETUP.md](supabase/SETUP.md) para el alta inicial de Supabase y las cuentas administradoras.
