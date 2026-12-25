# Instalar el agente para un cliente

Cada cliente lleva su propia carpeta, base de datos, claves, dominio y número. En un mismo servidor solo cabe una instalación, porque usa los puertos 80 y 443.

## 1. WhatsApp (Meta)

1. En [developers.facebook.com](https://developers.facebook.com/apps) crea una app de tipo Empresa y agrega WhatsApp.
2. Registra el número del negocio y copia el **identificador del número de teléfono**. No es el número mismo.
3. En la configuración del negocio crea un usuario del sistema con acceso a la app y genera un **token permanente** con el permiso `whatsapp_business_messaging`. El token temporal de prueba vence.
4. En Configuración de la app > Básica copia la **clave secreta de la app**.
5. Agrega un medio de pago. Desde octubre de 2026, Meta regala 1.000 mensajes de servicio al mes por número y [cobra los siguientes](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing). Sin medio de pago deja de entregarlos al pasar ese límite.

## 2. Anthropic

Crea una clave en [platform.claude.com](https://platform.claude.com/) y fija un límite de gasto mensual. El modelo se cambia con `AGENT_MODEL`. Claude Opus 5.6 exige que Anthropic retenga los datos por 30 días: inclúyelo en el aviso de privacidad del cliente.

## 3. Servidor

1. Apunta el dominio, por ejemplo `agente.minegocio.cl`, a la IP del servidor y abre los puertos 80 y 443.
2. Ejecuta `./instalar.sh` (o `./instalar.ps1` en Windows) y responde las preguntas.
3. Guarda en un gestor de contraseñas la clave del panel y una copia de `.env`. Sin `STORAGE_KEY` los datos no se pueden recuperar.

En Render u otro servicio con Docker: crea una base PostgreSQL nueva, copia las variables de `.env.example`, ejecuta `npm run migrate` una vez y usa un plan que no se duerma.

## 4. Conectar el webhook

En la app de Meta, WhatsApp > Configuración:

- **URL:** `https://TU-DOMINIO/webhooks/whatsapp`
- **Token de verificación:** el valor de `WA_VERIFY_TOKEN`
- Suscribe el campo `messages`. Si el dueño también usará la app WhatsApp Business con el mismo número, suscribe `smb_message_echoes`.

## 5. Poner en marcha

1. Entra a `https://TU-DOMINIO/panel` con el usuario `owner`.
2. Completa **Mi negocio** y haz unas 20 preguntas reales en **Probar**: precios, algo que no vendes, un reclamo, un descuento inventado.
3. Escribe al número desde otro teléfono. En modo borrador, la respuesta aparece en el panel y tú la envías.
4. Cuando el dueño esté conforme, cambia `BUSINESS_REPLY_MODE=send` en `.env` y ejecuta `docker compose up -d`.

## Operación

- **Pausar:** Mi negocio > Pausar el agente.
- **Avisos:** con `NOTIFY_WEBHOOK_URL`, el servicio avisa que una conversación necesita a una persona. El aviso no incluye datos del cliente.
- **Actualizar:** descarga la versión nueva sobre la carpeta, sin tocar `.env`, y ejecuta el instalador otra vez.
- **Respaldar:** `docker compose exec -T db pg_dump -U agente agente > respaldo.sql`, junto con `.env`.
- **Borrar datos antiguos:** `RETENTION_DAYS=30` elimina conversaciones con más de 30 días.
- **Registros:** `docker compose logs app`.

## Límites

- Solo responde dentro de las 24 horas desde el último mensaje del cliente. Después WhatsApp exige una plantilla aprobada, que esta versión no envía.
- No escucha audios ni ve imágenes: pide que lo escriban o pasa la conversación a una persona.
- No cobra, no agenda y no consulta stock en línea. El stock es el que diga la ficha.
- La revisión automática cubre montos y sitios web. Un horario o una política mal redactados en la ficha se repetirán igual.
