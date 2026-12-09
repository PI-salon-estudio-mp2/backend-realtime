# Prueba de sesión estable · 4 personas durante 10 minutos (Sprint 5)

Criterios que cubre:

- El servidor avisa a todos cuando alguien cambia su micrófono o cámara, y le envía el estado de todos a quien entra tarde.
- La pantalla compartida reemplaza el video sin cortar la llamada.
- La conexión no se cae al prender y apagar varias veces micrófono, cámara y pantalla.
- Sesión estable de 4 personas durante 10 minutos.
- Sin errores en la consola del navegador ni en los registros (logs) del servidor durante la revisión.

La prueba tiene dos partes: una **automática** (el servidor aguanta la carga y mantiene el estado sincronizado)
y una **grabada con 4 personas reales** sobre la aplicación publicada (la evidencia que se revisa).

## 1. Parte automática (`npm run prueba:sesion`)

`scripts/sesion-4-personas.ts` conecta 4 clientes reales de Socket.IO a una sala y a su llamada. Durante 10 minutos
cada uno, cada 0,75 a 2,25 s, hace una de estas cosas al azar: prende o apaga la cámara o el micrófono
(`media:state`), empieza o deja de presentar (`screen:state`), manda una señal WebRTC de ~3 KB a otro
(`rtc:signal`) o escribe en el chat. Al final revisa:

| Revisión | Resultado esperado |
|---|---|
| Desconexiones de los 4 sockets | 0 |
| `rtc:peer-left` recibidos (alguien se cayó de la llamada) | 0 |
| Respuestas con error (sin contar `SCREEN_BUSY`) | 0 |
| Personas presentando al mismo tiempo | Máximo 1 |
| Lo que cada uno ve de los demás (solo con los eventos recibidos) | Igual al estado real de cada uno |
| Ack de `rtc:join` de alguien que entra al final | Trae el estado real de los 4 (cámara, micrófono y pantalla) |
| Latencia de las respuestas | Se informa p50, p95 y máximo |

```bash
npm run prueba:sesion                    # servidor local en memoria (sin Firebase), 10 minutos
DURACION_MIN=1 npm run prueba:sesion     # versión de 1 minuto
```

Contra **producción** (Render), con 4 cuentas de prueba y una sala de prueba:

1. Abre `https://backend-realtime-s7sh.onrender.com/health` para despertar el servicio.
2. Inicia sesión con cada cuenta en la aplicación publicada, abre DevTools → Red, selecciona `/api/users/me` y copia el
   valor de `Authorization` sin la palabra `Bearer` (dura 1 hora).
3. Ejecuta:

   ```bash
   REALTIME_URL=https://backend-realtime-s7sh.onrender.com ROOM_ID=<ID sala de prueba> \
     TOKENS=<t1>,<t2>,<t3>,<t4> npm run prueba:sesion
   ```

   En producción no se escribe en el chat (para no llenar el historial), salvo con `CHAT=1`.
4. Guarda la salida (termina en `✔ Sesión estable…`) y una captura de los **logs de Render** del mismo intervalo
   sin errores.

`npm test` ejecuta además una versión de 5 segundos de esta sesión en cada cambio.

## 2. Parte grabada (4 personas, aplicación publicada)

Grabación **completa y sin cortes** de la pantalla de una de las personas (con la URL de producción visible) y
DevTools → Consola abierto en otra ventana o al final. Cada persona en un dispositivo o navegador distinto.
Antes de empezar: abre `/health` del tiempo real y de la API para despertar Render.

| Minuto | Quién | Acción | Qué se debe ver |
|---|---|---|---|
| 0:00 | A, B, C | Entran a la sala con cámara y micrófono | Los 3 se ven y se escuchan; la cuadrícula se adapta |
| 0:30 | A | Silencia el micrófono | B y C ven el micrófono tachado de A (recuadro y lista de participantes) |
| 1:00 | B | Apaga la cámara | A y C ven el avatar de B y la cámara tachada |
| 1:30 | C | Comparte su pantalla | A y B ven la pantalla de C como recuadro principal y «@C está presentando»; **la llamada no se corta** (se sigue escuchando a C) |
| 2:00 | A | Intenta compartir pantalla | El botón está deshabilitado: «@C está presentando…» |
| 2:30 | D | **Entra tarde** a la sala | D ve desde el primer momento: micrófono de A tachado, cámara de B apagada y la pantalla de C como principal |
| 3:00 | C | Deja de compartir (botón del navegador) | Vuelve la cuadrícula para todos; «@C dejó de presentar»; la cámara de C vuelve |
| 3:30–6:30 | Todos | Cada uno prende y apaga **5 veces seguidas** micrófono y cámara; A y D comparten y dejan de compartir pantalla 3 veces cada uno | Nadie sale de la llamada; los íconos terminan en el estado correcto para todos |
| 6:30 | B | Cierra la pestaña y vuelve a entrar | Los demás dejan de verlo y lo vuelven a ver; B ve el estado correcto de todos |
| 7:00 | D | Comparte pantalla y **cierra la pestaña** sin dejar de compartir | Los demás dejan de ver la pantalla de D y vuelve la cuadrícula |
| 7:30–10:00 | Todos | Conversan y escriben en el chat | Audio, video y chat estables |
| 10:00 | Todos | Abren DevTools → Consola | Sin errores rojos. Captura de los logs de Render del mismo intervalo sin errores |

### Registro de la sesión

| Dato | Valor |
|---|---|
| Fecha y hora | |
| Participantes (nombre, dispositivo, navegador, red) | |
| Enlace al video | |
| Resultado de `npm run prueba:sesion` contra producción | |
| Errores en la consola (sí/no y cuáles) | |
| Errores en los logs de Render (sí/no y cuáles) | |
| Cortes de llamada (minuto y causa) | |
