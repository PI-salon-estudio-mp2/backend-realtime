# Eventos de tiempo real · backend-realtime (chat y señalización WebRTC)

Servidor: **https://backend-realtime-s7sh.onrender.com** (Socket.IO 4). La API REST y su Swagger están en
https://backend-api-7xa7.onrender.com/docs/.

Este documento lista cada evento de Socket.IO: su **nombre**, los **datos que envía** y **quién lo recibe**.
Es el mismo contrato que usa el frontend (`frontend/docs/chat-tiempo-real.md`, `frontend/docs/video-webrtc.md`
y `src/socket/eventos.ts`). El chat (Sprints 2 y 3) está en las secciones 1 a 5; la señalización WebRTC
del video (TS-03, Sprint 4) está en la sección 6.

Todas las respuestas (ack) tienen la forma `{ ok: true, data }` o `{ ok: false, error: { code, message } }`.
`message` es un texto listo para mostrar al estudiante.

## 1. Conexión (handshake)

```ts
io("https://backend-realtime-s7sh.onrender.com", {
  auth: (cb) => cb({ token: "<ID token de Firebase>" }), // se pide uno vigente en cada (re)conexión
});
```

| Qué pasa | Resultado |
|---|---|
| Token válido de una cuenta con perfil | Conexión aceptada; el servidor guarda `uid`, `username` y `avatar` |
| Sin token, token inválido, expirado o de una cuenta eliminada | `connect_error` con `err.data.code = "UNAUTHORIZED"` |
| Cuenta de Google que aún no eligió nombre de usuario | `connect_error` con `err.data.code = "PROFILE_INCOMPLETE"` |
| Firebase no respondió | `connect_error` con `err.data.code = "SERVER_UNAVAILABLE"` |

## 2. Eventos que envía el cliente

| Evento | Datos que envía | Respuesta (ack) | Errores |
|---|---|---|---|
| `room:join` | `{ roomId }` | `{ sala: { id, nombre, anfitrionUid, rol }, presentes: [Usuario], historial: [Mensaje], hayMasHistorial }`. `rol` es `"administrador"` (anfitrión) o `"invitado"`. `historial` son los **últimos 50** mensajes, del más viejo al más nuevo | `VALIDATION_ERROR`, `ROOM_NOT_FOUND` |
| `room:leave` | `{ roomId }` | `{ salaId }` | `NOT_IN_ROOM` |
| `message:send` | `{ roomId, texto }` (1 a 1000 caracteres) | El `Mensaje` guardado en Firestore | `NOT_IN_ROOM`, `VALIDATION_ERROR`, `ROOM_NOT_FOUND` |
| `history:before` | `{ roomId, antesDe, limite }`. `antesDe`: fecha ISO del mensaje más viejo en pantalla. `limite`: 1 a 50 (si no viene, 50) | `{ mensajes: [Mensaje], hayMas }`: los anteriores a `antesDe`, del más viejo al más nuevo. `hayMas` indica si quedan más viejos | `NOT_IN_ROOM`, `VALIDATION_ERROR`, `SERVER_UNAVAILABLE` |
| `room:closed` | `{ roomId }`. Lo emite el anfitrión **después** de `DELETE /api/rooms/:id` | `{ salaId }` | `VALIDATION_ERROR`, `ROOM_STILL_EXISTS` (la sala todavía existe) |

## 3. Eventos que envía el servidor

| Evento | Datos que envía | Quién lo recibe | Cuándo |
|---|---|---|---|
| `message:new` | `Mensaje` | Solo los sockets que están en **esa** sala (incluido quien lo escribió) | Cada vez que se guarda un mensaje |
| `presence:update` | `{ salaId, presentes: [Usuario] }` | Solo los sockets de esa sala | Alguien entra, sale, se desconecta o se reconecta |
| `room:deleted` | `{ salaId }` | Todos los sockets que estaban en esa sala; después quedan fuera de ella | El anfitrión eliminó la sala (`room:closed`), o alguien intentó escribir en una sala que ya no existe |

**Tipos**

```ts
Usuario = { uid: string; username: string; avatar: string }
Mensaje = { id: string; salaId: string; autorUid: string | null; autorUsername: string; texto: string; creadoEn: string /* ISO */ }
```

## 4. Reglas

- **Aislamiento por sala:** un socket solo puede escribir o leer historial de la sala en la que entró con
  `room:join`, y `message:new` se emite solo a esa sala. Un socket está en una sola sala a la vez.
- **Persistencia:** cada mensaje lo guarda el **servidor** en `rooms/{id}/messages` (el navegador nunca escribe
  en Firestore). No se guardan mensajes de salas borradas ni de cuentas eliminadas.
- **Historial por partes:** al entrar llegan los últimos 50; con `history:before` se piden de 50 en 50 hacia
  atrás. En Firestore: `where(creadoEn < antesDe)`, `orderBy(creadoEn, desc)`, `limit(limite + 1)`; si llega
  el de sobra, `hayMas = true`.
- **Permisos de sala:** editar (`PATCH /api/rooms/:id`) y eliminar (`DELETE /api/rooms/:id`) los hace la API
  y solo para el anfitrión; cualquier otro recibe **403 FORBIDDEN**. `room:closed` solo avisa si la sala ya
  **no existe** en Firestore, así que nadie puede cerrar una sala ajena que sigue viva.
- **Reconexión:** el cliente de Socket.IO reintenta solo (1 s, 2 s, … hasta 8 s) y, al volver, el frontend
  emite otra vez `room:join`; el servidor lo devuelve a la sala con el historial actualizado y avisa la
  presencia. Si la caída dura menos de 2 minutos, además se recuperan las salas del socket y los mensajes
  que se perdió (`connectionStateRecovery`). El token se vuelve a verificar en cada reconexión.

## 5. Códigos de error

| Código | Significado |
|---|---|
| `UNAUTHORIZED` | Sesión no válida o expirada |
| `PROFILE_INCOMPLETE` | Falta elegir el nombre de usuario |
| `VALIDATION_ERROR` | Datos mal escritos (ID de sala, mensaje vacío o largo, fecha o límite inválidos) |
| `ROOM_NOT_FOUND` | La sala no existe (o se eliminó) |
| `NOT_IN_ROOM` | El socket no está en esa sala |
| `ROOM_STILL_EXISTS` | Se intentó cerrar una sala que todavía existe |
| `SERVER_UNAVAILABLE` | Firestore no respondió; se puede reintentar |
| `PEER_NOT_FOUND` | (Video) La persona a la que iba dirigida la señal ya no está en la llamada de esa sala |

## 6. Video: señalización WebRTC (TS-03 · US-09 · US-12)

El video usa una **malla P2P con simple-peer**: cada navegador abre una conexión con cada uno de los demás que
están en la llamada. El servidor **solo reenvía la señalización** (ofertas, respuestas y candidatos ICE); el audio
y el video viajan directo entre navegadores o, si la red no lo permite, por el servidor TURN. Los acks siguen la
misma forma `{ ok: true, data }` o `{ ok: false, error: { code, message } }`.

```mermaid
sequenceDiagram
    participant A as Navegador A (entra)
    participant S as backend-realtime
    participant B as Navegador B (ya estaba)
    A->>S: rtc:config
    S-->>A: { iceServers } (STUN y TURN desde variables de entorno)
    A->>S: rtc:join { roomId, camara, microfono }
    S->>B: rtc:peer-joined (A)
    S-->>A: ack { peers: [B] }
    A->>S: rtc:signal { to: B, signal: oferta }
    S->>B: rtc:signal { from: A, signal: oferta }
    B->>S: rtc:signal { to: A, signal: respuesta }
    S->>A: rtc:signal { from: B, signal: respuesta }
    A-->>B: candidatos ICE por rtc:signal (mismo camino)
    A-->>B: audio y video P2P (STUN / TURN)
    A->>S: rtc:leave (o cierra la pestaña)
    S->>B: rtc:peer-left { peerId, uid }
```

**Reglas clave**

- **Quien entra es el iniciador** con cada persona que ya estaba; los que ya estaban solo responden. Así nunca se
  cruzan dos ofertas. Las entradas de una misma sala se atienden de a una.
- Los participantes se identifican por **`peerId` = `socket.id`**, no por `uid`: la misma cuenta puede estar en dos
  pestañas o dispositivos y cada una es una conexión distinta.
- Cada sala tiene un canal aparte, `llamada:<ID de la sala>`, con los sockets que están en la llamada. Estar en el
  chat de la sala no obliga a estar en la llamada: quien entra «solo con el chat» no aparece en la lista de peers.
- Aislamiento: una señal solo se reenvía si **los dos** están en la llamada de la **misma** sala; nunca llega a otra sala.

### 6.1 Eventos que envía el cliente

| Evento | Datos que envía | Respuesta (ack) | Errores |
|---|---|---|---|
| `rtc:config` | `{}` | `{ iceServers }`: STUN y TURN leídos de las variables de entorno | — |
| `rtc:join` | `{ roomId, camara: boolean, microfono: boolean }` | `{ peers: [Peer] }`: los **otros** sockets que ya están en la llamada | `NOT_IN_ROOM` (primero `room:join`), `VALIDATION_ERROR` (ID o estados mal escritos), `SERVER_UNAVAILABLE` |
| `rtc:signal` | `{ roomId, to: peerId, signal }` | `{ to }` | `NOT_IN_ROOM` (quien envía no está en la llamada), `PEER_NOT_FOUND` (el destino ya no está en la llamada de esa sala), `VALIDATION_ERROR` (falta `to`, `signal` no es un objeto o pesa más de 64 KB) |
| `media:state` | `{ roomId, camara: boolean, microfono: boolean }` | `{ camara, microfono }` | `NOT_IN_ROOM`, `VALIDATION_ERROR` |
| `rtc:leave` | `{ roomId }` | `{ salaId }` | — (responde ok aunque no estuviera en la llamada) |

`signal` es **opaco**: el servidor no lo lee ni lo valida, solo lo reenvía tal cual. Se limita a 64 KB para que
nadie use el servidor como relevo de archivos.

### 6.2 Eventos que envía el servidor

| Evento | Datos que envía | Quién lo recibe | Cuándo |
|---|---|---|---|
| `rtc:peer-joined` | `Peer` | Los **demás** sockets de la llamada de esa sala | Alguien hizo `rtc:join` |
| `rtc:signal` | `{ from: peerId, signal }` | Solo el socket `to` | Alguien le mandó señalización |
| `media:state` | `{ peerId, uid, camara, microfono }` | Los **demás** de la llamada | Alguien apagó o prendió la cámara o el micrófono |
| `rtc:peer-left` | `{ peerId, uid }` | Los demás de la llamada | `rtc:leave`, `room:leave`, cambio de sala, desconexión del socket (cerrar la pestaña, perder la red) o sala eliminada |

```ts
Peer = { peerId: string; uid: string; username: string; avatar: string; camara: boolean; microfono: boolean }
```

### 6.3 Servidores STUN y TURN (variables de entorno)

El navegador pide la configuración con `rtc:config`; así las credenciales del TURN nunca están en el código del
frontend ni en el repositorio. Las variables se definen en el `.env` local y en el panel de Render.

| Variable | Ejemplo | Uso |
|---|---|---|
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Servidores STUN, separados por coma |
| `TURN_URLS` | `turn:relay1.expressturn.com:3478,turn:relay1.expressturn.com:443` | Servidores TURN de expressturn.com (el servidor exacto sale del panel de la cuenta), separados por coma |
| `TURN_USERNAME` | (de expressturn.com) | Usuario del TURN |
| `TURN_CREDENTIAL` | (de expressturn.com) | Contraseña del TURN |

Resultado de `rtc:config`: `[{ urls: STUN_URLS }, { urls: TURN_URLS, username, credential }]`. Sin `TURN_URLS` solo
se entrega STUN (sirve en la misma red, pero puede fallar entre redes distintas, por ejemplo Wi-Fi y datos móviles).
Si hay `TURN_URLS` pero falta `TURN_USERNAME` o `TURN_CREDENTIAL`, el TURN se omite y el servidor lo avisa en el
registro al arrancar: un navegador rechaza un TURN sin credenciales y con él fallaría todo el video.

### 6.4 Casos límite

| Caso | Qué hace el servidor |
|---|---|
| El destinatario de una señal ya no está en la llamada | Responde `PEER_NOT_FOUND`; no envía nada |
| Alguien hace `rtc:join` estando ya en la llamada | Primero emite `rtc:peer-left` de su conexión anterior y luego lo trata como nuevo |
| Alguien entra y sale rápido | Cada entrada y salida se atiende en orden; los demás reciben `rtc:peer-joined` y luego `rtc:peer-left` |
| Se cierra la pestaña o se pierde la conexión | En `disconnecting` emite `rtc:peer-left` a los demás y lo saca del canal |
| Reconexión | El socket nuevo tiene otro `socket.id`: el frontend vuelve a hacer `room:join` y luego `rtc:join`. Si `connectionStateRecovery` recupera el socket, se le saca del canal de llamada y entra como nuevo |
| La sala se elimina | Todos reciben `room:deleted` y `rtc:peer-left` de los demás; el canal queda vacío |
| Usuario sin sesión válida | No llega a estos eventos: el handshake rechaza la conexión con `UNAUTHORIZED` |
