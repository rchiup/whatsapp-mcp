# Agente de WhatsApp para negocios

Atiende a los clientes de un negocio por WhatsApp con IA. Responde cuando llega el mensaje, usa solo la información que escribió el dueño y pasa la conversación a una persona cuando corresponde.

- **Canal oficial:** WhatsApp Cloud API de Meta. También admite conexión por QR (Baileys), que no es oficial, solo para pruebas.
- **Panel del dueño** (`/panel`): ficha del negocio, borradores por aprobar, conversaciones que esperan a una persona y una página para probar el agente.
- **Control:** parte en modo borrador. En modo automático, una respuesta con un monto o un sitio web que no está en la ficha no se envía: queda para revisión.
- **MCP con OAuth** (`/mcp`): permite revisar y responder las conversaciones desde ChatGPT o Claude.
- **Datos cifrados** en PostgreSQL, con una instalación separada por cliente.

## Instalar

Necesitas Docker, un dominio que apunte al servidor (puertos 80 y 443 abiertos) y los datos de WhatsApp y Anthropic. La [guía de instalación](INSTALAR.md) explica cómo obtenerlos.

```sh
./instalar.sh      # Linux o macOS
./instalar.ps1     # Windows
```

## Desarrollo

```sh
npm ci
npm test           # no envía mensajes reales ni llama a la IA
```

| Archivo | Función |
|---|---|
| `server.mjs` | Servidor, conexión por QR y herramientas MCP |
| `cloud.mjs` | Webhook y envío por la API oficial |
| `agent.mjs` | Instrucciones, llamada al modelo y revisión de montos y sitios |
| `worker.mjs` | Cuándo responde el agente, reintentos y derivaciones |
| `business.mjs` | Estado cifrado de cada conversación y envío sin duplicados |
| `panel.mjs` | Panel del dueño |

El uso personal, sin `BUSINESS_MODE`, no cambia. El piloto con tareas programadas de ChatGPT está en [business-pilot/OPERACION.md](business-pilot/OPERACION.md).
