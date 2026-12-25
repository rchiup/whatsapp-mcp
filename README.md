# WhatsApp MCP

Servidor MCP de WhatsApp privado con almacenamiento cifrado y OAuth.

## Piloto para negocios
En esta rama se suma un modo de negocio separado y deshabilitado por defecto.
Mantiene la instalación personal existente sin cambiar su flujo normal.
Para preparar un número comercial de prueba en una base/instancia separada:

- [Guía operativa y comercial](business-pilot/OPERACION.md)
- [Prompt para ChatGPT](business-pilot/AGENT.md)
- [Configuración de ejemplo](.env.example)
- [Esquema PostgreSQL](business-pilot/schema.sql)

`npm test` ejecuta pruebas locales sin enviar mensajes de WhatsApp reales.
