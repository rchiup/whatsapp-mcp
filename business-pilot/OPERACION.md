# Piloto comercial: WhatsApp MCP para negocios
Fecha de preparación: 25-12-2026.

> Este documento describe el piloto con tareas programadas de ChatGPT y conexión por QR.
> Para el agente que responde al recibir el mensaje por la API oficial, usa [INSTALAR.md](../INSTALAR.md).

## Qué vendemos
Conexión administrada de un número comercial de WhatsApp a la IA que el cliente ya paga.
No es un chatbot con una API de IA propia. El MVP incluye instalación, configuración de
una tarea, plantilla de atención basada en fuentes oficiales, soporte y desconexión.
El cliente aporta su suscripción de IA. Acordar instalación, soporte e infraestructura antes de cobrar.

## Arquitectura
- Un despliegue Docker/Render por empresa, un número, una base PostgreSQL/Neon
  exclusiva, una clave de cifrado y contraseña OAuth propias.
- El MCP recibe mensajes directos de texto nuevos mientras el servicio está conectado.
  Agrupa eventos por conversación, conserva un máximo de ocho mensajes por hilo,
  excluye grupos, historial importado, estados y mensajes efímeros. Los chats con
  solo audio, medios o documentos requieren atención humana.
- ChatGPT utiliza una tarea programada para consultar pendientes y elaborar respuestas.
- Las respuestas reales son opt-in, con el permiso de escritura correspondiente. El resto
  de herramientas personales del MCP no está disponible en modo negocio.
- La cola usa revisiones; si el hilo cambió o ya se atendió, no se autoriza el mismo envío.
  Las transmisiones inciertas quedan reservadas para revisión manual; nunca se reintentan
  solas. La carrera entre una respuesta manual y un envío ya iniciado no puede eliminarse
  por completo. El prestador debe monitorizar desconexiones y errores.

## Instalación para un piloto sin tocar producción
1. Usar la rama de piloto (no main) del repo. Crear una base PostgreSQL NUEVA, no una
   rama clonada con datos personales. Ejecutar `schema.sql` en ella.
2. Crear UN nuevo servicio web Docker en Render, apuntando a esa rama. Seleccionar
   plan gratis solo para prueba si está disponible; no comprar ni contratar nada
   sin autorización. Health check: /health. Desactivar autodeploy de la rama en el piloto.
3. Configurar variables según `.env.example`. Generar independientemente:
   - `OWNER_PASSWORD`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
   - `STORAGE_KEY`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
   - `DATABASE_URL`: conexión privada de la nueva base con TLS.
   - `PUBLIC_ORIGIN`: URL HTTPS exacta del servicio nuevo (sin /mcp).
   - `BUSINESS_MODE=true`; `BUSINESS_REPLY_MODE=draft`; `ENABLE_PAIRING=false`.
   Nunca compartir claves por ChatGPT, correo o repositorio. Mantenerlas en el gestor del host.
4. Confirmar arranque y estado storage-ready. En el servicio nuevo cambiar
   `ENABLE_PAIRING=true` y abrir la raíz HTTPS autenticada (usuario owner, contraseña
   elegida). Escanear QR desde Dispositivos vinculados de un NÚMERO DE PRUEBA dedicado.
5. En ChatGPT del piloto, crear/conectar una app MCP remota con
   `https://<servicio-nuevo>/mcp` y OAuth. Completar autorización del dueño en esa página.
   Disponibilidad de apps personalizadas y permisos depende del plan/cuenta.
6. Enviar un mensaje de prueba desde otro número que haya dado autorización. Verificar
   `business_pending`, crear respuesta de ejemplo, revisar fuentes y duplicados.
7. Copiar `AGENT.md`, completar datos, probar en conversación normal y solo después
   configurar la tarea programada en ChatGPT. Validar el acceso durante una ejecución
   real en segundo plano (no asumir que el conector será accesible por la tarea).
8. Solo tras aprobación explícita del dueño: habilitar `BUSINESS_REPLY_MODE=send`,
   volver a importar herramientas y otorgar permiso OAuth de escritura. Verificar
   la política de aprobación de ChatGPT y probar UNA respuesta a un contacto consentido.
   Si ChatGPT exige confirmación, mantener la operativa de borradores/aprobación.
9. Desconexión de emergencia: deshabilitar el envío en el host, pausar tarea,
   desvincular dispositivo desde WhatsApp del número comercial y revocar app.

## Límites que impiden prometer atención inmediata
- Según documentación actual de OpenAI, las tareas periódicas de planes pagados
  pueden repetirse como máximo una vez por hora, con posibles retrasos. WhatsApp/MCP
  personalizado no es un disparador nativo documentado. No prometer respuesta 24/7
  instantánea, un cron de un minuto ni consumo de IA ilimitado.
- No sabemos aún si la cuenta y configuración del cliente permitirán escrituras
  desatendidas en tareas. La prueba de integración real es obligatoria.
- Render gratuito puede suspender el servicio sin tráfico HTTP; al estar dormido no
  hay receptor de WhatsApp activo. Para un SLA comercial se requiere hosting
  siempre activo y comprobar reconexiones; presupuestar por cliente.
- El código no realiza cobros ni alta autoservicio. La v1 es onboarding manual
  de 1–3 clientes. El repositorio de origen es público: el activo a vender es
  el servicio administrado, no exclusividad del código.
- La bandeja solo muestra hilos de las últimas 24 horas. La eliminación de datos
  debe operarse explícitamente; el ejemplo siguiente borra filas de más de 30 días
  de la base exclusiva del negocio; acordar retención con el cliente antes de ejecutarlo.
  `DELETE FROM public.wa_business_inbox WHERE ts < extract(epoch FROM now())::bigint - 2592000;`
- La cola es para prueba con bajo volumen; no hay monitoreo proactivo, facturación, pruebas reales de WhatsApp ni alta multiusuario.

## Criterios de aceptación antes de cobrar
- Número/DB separados, QR autenticado, credenciales no compartidas.
- Mensaje nuevo aparece en una tarea real; historial/grupos no aparecen.
- Al repetir tarea, no se duplica una respuesta.
- Un humano contesta y el pendiente se cierra; revisión obsoleta rechazada.
- Una consulta sin información genera borrador o derivación, no una invención.
- Envío en tarea real verificable con todas las aprobaciones aplicables.
- Reinicio y desconexión controlados; prueba de pérdida de conexión.
- Medir latencia, tiempo del dueño ahorrado, porcentaje de casos contestables y costos
  antes de prometer el servicio a otros clientes.

Referencias de plataforma:
- https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt
- https://learn.chatgpt.com/docs/automations
- https://help.openai.com/en/articles/20001495-managing-app-permissions-in-chatgpt
