# Eventos de tiempo real · backend-realtime (chat y señalización WebRTC)

Servidor: **https://backend-realtime-s7sh.onrender.com** (Socket.IO 4). La API REST y su Swagger están en
https://backend-api-7xa7.onrender.com/docs/.

Este documento lista cada evento de Socket.IO: su **nombre**, los **datos que envía** y **quién lo recibe**.
Es el mismo contrato que usa el frontend (`frontend/docs/chat-tiempo-real.md`, `frontend/docs/video-webrtc.md`
y `src/socket/eventos.ts`). El chat (Sprints 2 y 3) está en las secciones 1 a 5; la señalización WebRTC
del video (TS-03, Sprint 4) está en la sección 6, y los estados de cámara, micrófono y pantalla compartida
(US-13 y US-14, Sprint 5) en la sección 7.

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
| `SCREEN_BUSY` | (Pantalla) Otra persona ya está presentando en esa sala; el `message` dice quién |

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
Peer = { peerId: string; uid: string; username: string; avatar: string; camara: boolean; microfono: boolean; presentando: boolean }
```

`presentando` se agregó en el Sprint 5 (sección 7).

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

## 7. Sprint 5 · Cámara, micrófono y pantalla compartida (US-13 · US-14)

> **Contrato publicado el primer día del Sprint 5** (acción de la retrospectiva del Sprint 4), para que el
> frontend programe sobre él desde el principio. Los nombres y datos de esta sección no cambian durante el sprint;
> si algo tuviera que cambiar, se avisa en el PR y en este documento.

### 7.1 Qué cambia y qué no

| Evento | Estado | Qué hace |
|---|---|---|
| `media:state` | Igual que en el Sprint 4 (sección 6), con reglas más estrictas | Cámara o micrófono encendido/apagado. El servidor lo guarda y avisa a **todos** los demás de la llamada |
| `screen:state` | **Nuevo** (cliente ↔ servidor) | Empezar o dejar de presentar la pantalla. El servidor lo guarda, deja presentar a **una persona a la vez** por sala y avisa a todos los demás |
| `rtc:join` (ack `peers`) y `rtc:peer-joined` | Se agrega el campo `presentando` a `Peer` | **Quien entra tarde** recibe el estado de todos (cámara, micrófono y quién presenta) en la respuesta de `rtc:join`, sin esperar a ningún evento |
| `rtc:signal`, `rtc:config`, `rtc:leave`, `rtc:peer-left` | Sin cambios | La pantalla viaja por la **misma conexión P2P** (`replaceTrack`): no hay renegociación ni eventos de señalización nuevos |

Hasta el Sprint 4 el frontend avisaba «estoy presentando» por el canal de datos de cada conexión P2P
(`{"t":"pantalla","on":true}`). Con `screen:state` el **servidor es la fuente de verdad**:

- quien entra tarde sabe quién presenta **antes** de que se conecte el video (y aunque la conexión P2P con quien presenta falle);
- si dos personas pulsan «Compartir pantalla» al mismo tiempo, **solo una** presenta (la otra recibe `SCREEN_BUSY`);
- si quien presenta se cae, cierra la pestaña o sale, todos reciben `presentando: false` y la cuadrícula vuelve a la normalidad.

### 7.2 Eventos que envía el cliente

| Evento | Datos que envía | Respuesta (ack) | Errores |
|---|---|---|---|
| `media:state` | `{ roomId, camara: boolean, microfono: boolean }` | `{ camara, microfono }` (el estado que quedó guardado) | `NOT_IN_ROOM` (no está en la llamada de esa sala), `VALIDATION_ERROR` |
| `screen:state` | `{ roomId, presentando: boolean }` | `{ presentando }` (el estado que quedó guardado) | `NOT_IN_ROOM` (no está en la llamada de esa sala), `VALIDATION_ERROR` (`presentando` no es verdadero o falso), `SCREEN_BUSY` (otra persona ya presenta; `message` = «@nombre está presentando. Cuando termine, podrás compartir tu pantalla.») |

### 7.3 Eventos que envía el servidor

| Evento | Datos que envía | Quién lo recibe | Cuándo |
|---|---|---|---|
| `media:state` | `{ peerId, uid, camara, microfono }` | Los **demás** de la llamada de esa sala | Alguien cambió su cámara o su micrófono |
| `screen:state` | `{ peerId, uid, presentando }` | Los **demás** de la llamada de esa sala | Alguien empezó o dejó de presentar. También `presentando: false` **antes** de `rtc:peer-left` si quien presentaba sale de la llamada (`rtc:leave`, `room:leave`, otra sala, nuevo `rtc:join`) o se le cae la conexión |

```ts
EstadoPantalla = { peerId: string; uid: string; presentando: boolean }
Peer = { peerId, uid, username, avatar, camara, microfono, presentando } // ack de rtc:join y rtc:peer-joined
```

### 7.4 Reglas

1. **Una sola persona presenta por sala.** `screen:state { presentando: true }` se rechaza con `SCREEN_BUSY` si otro
   socket de la llamada ya presenta. Las peticiones de una misma sala se atienden de a una (la misma cola que `rtc:join`),
   así que si dos lo piden a la vez, gana la primera que llega.
2. **Idempotente.** Repetir el estado que ya tiene (por ejemplo, `presentando: false` sin estar presentando, o el mismo
   `camara`/`microfono`) responde ok y **no** reenvía nada a los demás. Prender y apagar muchas veces seguidas no
   genera eventos de más ni corta la llamada: el servidor solo guarda el estado y avisa.
3. **Orden garantizado.** Socket.IO entrega los eventos de un mismo socket en el orden en que se enviaron: si alguien
   prende y apaga rápido, los demás terminan siempre con el último estado.
4. **Estado de quien entra tarde.** El ack de `rtc:join` trae `peers[]` con `camara`, `microfono` y `presentando` de cada
   uno. El frontend pinta ese estado de una vez y después solo aplica los `media:state` y `screen:state` que lleguen.
5. **Mientras presenta**, el frontend sigue mandando `media:state` con `camara: true` (para los demás el video está
   encendido: es la pantalla). Al dejar de presentar manda el estado real de la cámara.
6. **Al entrar de nuevo a la llamada** (`rtc:join` otra vez, por ejemplo después de reconectarse), el servidor lo trata
   como alguien nuevo con `presentando: false`. Si el frontend seguía compartiendo, vuelve a enviar
   `screen:state { presentando: true }` después del ack; si recibe `SCREEN_BUSY`, deja de compartir y lo explica.
7. **Quien está solo en el chat** (no hizo `rtc:join`) no puede presentar: responde `NOT_IN_ROOM`.
8. **Latido de la conexión.** El servidor manda un ping cada 25 s y espera la respuesta hasta 40 s (Socket.IO trae 20 s).
   Un corte corto de la red, o la pestaña en segundo plano mientras se presenta otra ventana, no tumba el socket ni la
   llamada. Si se cierra la pestaña, los demás se enteran al instante (el navegador cierra el socket).

La prueba de una sesión de 4 personas durante 10 minutos está en [prueba-sesion-4-personas.md](prueba-sesion-4-personas.md).

### 7.5 Secuencias

```mermaid
sequenceDiagram
    participant A as A (presenta)
    participant S as backend-realtime
    participant B as B (ya estaba)
    participant C as C (llega tarde)
    A->>S: screen:state { roomId, presentando: true }
    S->>B: screen:state { peerId: A, uid, presentando: true }
    S-->>A: ack { presentando: true }
    Note over A,B: A cambia la pista de su cámara por la de la pantalla (replaceTrack): la llamada no se corta
    C->>S: rtc:join { roomId, camara, microfono }
    S->>A: rtc:peer-joined (C)
    S->>B: rtc:peer-joined (C)
    S-->>C: ack { peers: [A (presentando: true), B] }
    Note over C: C pone la pantalla de A como recuadro principal desde el primer momento
    B->>S: screen:state { roomId, presentando: true }
    S-->>B: ack error SCREEN_BUSY «@A está presentando…»
    A->>S: media:state { roomId, camara: true, microfono: false }
    S->>B: media:state { peerId: A, camara: true, microfono: false }
    S->>C: media:state { peerId: A, camara: true, microfono: false }
    A--xS: se cae la conexión
    S->>B: screen:state { peerId: A, presentando: false }
    S->>C: screen:state { peerId: A, presentando: false }
    S->>B: rtc:peer-left { peerId: A }
    S->>C: rtc:peer-left { peerId: A }
```

### 7.6 Qué hace el frontend (resumen para FE)

| Momento | Qué emite / qué escucha |
|---|---|
| Pulsa «Silenciar» / «Activar micrófono» / «Apagar cámara» / «Encender cámara» | Emite `media:state` con el estado completo |
| Pulsa «Compartir pantalla» y elige qué compartir | Hace `replaceTrack` y emite `screen:state { presentando: true }`. Si la respuesta es `SCREEN_BUSY`, vuelve a poner su video y muestra el `message` |
| Pulsa «Dejar de compartir» o el botón del navegador | Hace `replaceTrack` de vuelta y emite `screen:state { presentando: false }` |
| Llega `screen:state` | Marca o desmarca a `peerId` como presentador (recuadro principal y aviso «@nombre está presentando su pantalla») |
| Llega `rtc:peer-left` | Quita a esa persona (si presentaba, ya llegó antes su `presentando: false`) |
| Entra tarde | Usa `peers[].presentando` del ack de `rtc:join` |

### 7.7 Casos límite

| Caso | Qué hace el servidor |
|---|---|
| Dos personas piden presentar a la vez | Atiende una por una: la primera presenta y la segunda recibe `SCREEN_BUSY` |
| Quien presenta cierra la pestaña, pierde la red o cambia de sala | `screen:state { presentando: false }` y después `rtc:peer-left` a los demás; la sala queda libre para que otra persona presente |
| Quien presenta vuelve a hacer `rtc:join` | Igual que arriba; entra de nuevo con `presentando: false` |
| Se apaga y prende 50 veces seguidas el micrófono, la cámara o la pantalla | Cada cambio se guarda y se reenvía en orden; la llamada y las conexiones P2P no se tocan |
| Repite el mismo estado | Responde ok y no avisa a nadie |
| `presentando` no es booleano o falta `roomId` | `VALIDATION_ERROR` |
| La sala se elimina mientras alguien presenta | `room:deleted` y `rtc:peer-left` como en la sección 6.4 |
