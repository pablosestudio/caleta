# Preparar el panel seguro de Caleta

La web estática no contiene contraseñas ni una clave privada. Supabase presta la autenticación y la base de datos; las tablas tienen Row Level Security y solo las cuentas registradas como administradoras pueden gestionarlas.

## Configuración inicial

1. Crear un proyecto Supabase para Caleta y guardar sus credenciales en un gestor de contraseñas de la clienta.
2. En Authentication, desactivar el registro público de usuarios. La primera cuenta administradora se crea manualmente; la titular crea nuevos accesos desde el panel seguro.
   Configurar también las URL permitidas de retorno para la URL de GitHub Pages y, más adelante, el dominio definitivo (`/admin.html`), para que funcione el restablecimiento de contraseña.
3. Ejecutar `migrations/202610260001_caleta_admin_calendar.sql` una sola vez en el SQL Editor del proyecto.
4. Ejecutar también `migrations/202610270001_site_content_manager.sql` para habilitar la edición bilingüe del contenido, el almacenamiento de imágenes y la publicación pública segura de talleres.
5. Ejecutar `migrations/202610280001_admin_team_and_newsletter.sql` para permitir invitaciones de más administradores y crear las tablas privadas de consentimiento y campañas.
   Si al añadir administradores aparece un error de límite único o de columna `role`, ejecutar también `migrations/202611020001_admin_team_repair.sql`.
6. Ejecutar `migrations/202612140001_booking_intake.sql`. Esta migración habilita el alta pública validada sin conceder lectura pública de los datos personales.
7. La primera persona administradora se inserta una vez en `public.caleta_admins` usando su UUID de Auth. La migración marca la cuenta más antigua como titular; puede haber varias cuentas de administración, pero debe quedar al menos una.
8. Guardar `RESEND_API_KEY`, `RESEND_FROM_EMAIL` y `CALETA_SITE_URL` en los secretos de las Edge Functions. Resend se utiliza para avisar a administración y enviar decisiones al cliente. Sin esa configuración, la solicitud se guarda pero no se envía la alerta; el panel impide aceptar o rechazar sin correo.
9. Desplegar `functions/caleta-management` y `functions/caleta-booking` desde la raíz del proyecto con Supabase CLI. La primera requiere autenticación JWT y comprueba el rol administrador; la segunda permite solicitudes públicas, valida el origen y delega las comprobaciones de disponibilidad a la base de datos. `config.toml` define `verify_jwt = false` solo para `caleta-booking`.
10. La URL y la clave **publishable** (`sb_publishable_...`) se cargan desde el HTML público. Son valores públicos y solo deben usarse junto con RLS. No copiar en el sitio `sb_secret_...`, `service_role`, contraseñas ni claves privadas.
11. Publicar el sitio, publicar franjas o talleres desde `/admin.html` y hacer una solicitud de prueba antes de anunciar las reservas.

## Editor de contenido

Desde la pestaña **Contenido e imágenes** del panel, la persona administradora puede editar las copias públicas en castellano e inglés, SEO, tarifas mostradas, contacto, enlace de Instagram y paleta de color. La edición está dividida por secciones e incluye una vista previa de la web que cambia mientras se escribe. Puede cambiar el logotipo, las imágenes predeterminadas de las tres tarjetas de espacio y las imágenes de los tres talleres destacados; también puede actualizar la imagen de cada taller programado desde su formulario. Al restaurar una imagen de tarjeta vuelve a la imagen predeterminada de Caleta. Los archivos se almacenan en el bucket público `caleta-content` (solo las cuentas administradoras pueden subir, reemplazar o borrar objetos). Los formatos admitidos son JPG, PNG, WebP y AVIF hasta 5 MB.

El panel **Talleres** permite crear, modificar, programar y retirar talleres con imagen. El panel **Equipo** permite a la cuenta titular crear una cuenta con contraseña, o dar acceso a una cuenta de Supabase que ya tenga el correo confirmado. La contraseña solo pasa por la función segura de creación y nunca se guarda en la base de datos de Caleta ni en el repositorio; debe compartirse con la persona por un canal privado. Las invitaciones y campañas por correo siguen necesitando Resend.

La pestaña **Noticias por correo** solo usa suscripciones confirmadas y no incluye automáticamente los correos de las solicitudes de reserva. La suscripción pública, el doble consentimiento y la baja se activarán al conectar el proveedor de correo elegido; no enviar campañas hasta verificar esa integración.

La persona administradora puede solicitar desde `/admin.html` un restablecimiento por correo. Se recomienda exigir contraseñas de al menos 12 caracteres y activar MFA en Supabase antes de guardar datos reales.

## Reservas

- Caleta tiene que publicar franjas libres desde el panel para que aparezcan en el calendario público; talleres publicados aparecen como opciones con las plazas disponibles.
- Las solicitudes bloquean el espacio o descuentan plazas de taller mientras esperan decisión. La base de datos vuelve a validar el horario y la capacidad al guardar, por lo que un formulario desactualizado no puede reservar una opción ya ocupada.
- Al aceptar, Caleta fija la señal y añade instrucciones de pago o un enlace HTTPS. El cliente recibe un correo con un plazo de 24 horas. La integración con Resend debe estar configurada antes de usar estas acciones.
- El pago se comprueba manualmente; después, la administración marca la señal como recibida. No está conectada una pasarela ni se confirma un pago automáticamente.
- Las solicitudes vencidas se liberan al actualizar el calendario público o abrir la bandeja del panel. No hay un planificador Supabase configurado para actualizar estados mientras nadie accede al sitio.
- Antes de recoger datos reales, completar el aviso de privacidad con la identidad y los datos de contacto legales de Caleta, retención y derechos. El texto editable actual es solo informativo.
- Las tarifas gestionadas en el panel son orientativas; la página pública refleja los cambios guardados en el editor visual.
- Antes de aceptar datos reales hay que revisar la base jurídica, el aviso de privacidad, retención/eliminación, textos de cancelación, cookies y proveedor de correo/pago.

Nunca habilitar el formulario real ni añadir una clave secreta al repositorio. Mantener las tablas privadas; solo la función pública de disponibilidad debe devolver datos de agenda sin PII.
