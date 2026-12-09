/**
 * Contrato de eventos de Socket.IO (TS-02 y Sprint 3), de la señalización WebRTC (TS-03, Sprint 4) y
 * de los estados de cámara, micrófono y pantalla compartida (US-13 y US-14, Sprint 5).
 * El frontend usa estos mismos nombres y datos (frontend/docs/chat-tiempo-real.md y
 * frontend/docs/video-webrtc.md). La documentación completa está en docs/eventos-tiempo-real.md.
 * Todas las respuestas (ack) tienen la forma { ok: true, data } o { ok: false, error: { code, message } }.
 */

export interface ErrorSocket {
  code: string;
  message: string;
}

export type Respuesta<T> = { ok: true; data: T } | { ok: false; error: ErrorSocket };
export type Ack<T> = (respuesta: Respuesta<T>) => void;

export interface UsuarioSocket {
  uid: string;
  username: string;
  avatar: string;
}

export interface SalaSocket {
  id: string;
  nombre: string;
  anfitrionUid: string;
  /** «administrador» = quien creó la sala (mismo nombre que usa el frontend). */
  rol: "administrador" | "invitado";
}

export interface Mensaje {
  id: string;
  salaId: string;
  autorUid: string | null;
  autorUsername: string;
  texto: string;
  creadoEn: string; // ISO 8601
}

export interface Presencia {
  salaId: string;
  presentes: UsuarioSocket[];
}

/** Una página del historial, del mensaje más viejo al más nuevo. */
export interface PaginaHistorial {
  mensajes: Mensaje[];
  /** true si en Firestore quedan mensajes más viejos que el primero de la página. */
  hayMas: boolean;
}

/** Respuesta de room:join: la sala, quiénes están conectados y los últimos mensajes. */
export interface SalaUnida {
  sala: SalaSocket;
  presentes: UsuarioSocket[];
  historial: Mensaje[];
  /** US-11 · true si hay mensajes más viejos que los del historial (se piden con history:before). */
  hayMasHistorial: boolean;
}

/** TS-03 · Estado de la cámara y el micrófono de quien está en la llamada. */
export interface EstadoMedios {
  camara: boolean;
  microfono: boolean;
}

/**
 * TS-03 · Otro participante de la llamada. Se identifica por `peerId` (= socket.id), no por `uid`:
 * la misma cuenta puede estar en dos pestañas o dispositivos y cada uno es una conexión distinta.
 * Sprint 5 · `presentando` (US-14): está compartiendo su pantalla. Así quien entra tarde recibe en el
 * ack de `rtc:join` el estado completo de todos (cámara, micrófono y pantalla) desde el primer momento.
 */
export interface Peer extends EstadoMedios {
  peerId: string;
  uid: string;
  username: string;
  avatar: string;
  presentando: boolean;
}

/** Sprint 5 · US-14 · Aviso de que alguien empezó o dejó de presentar su pantalla. */
export interface EstadoPantalla {
  peerId: string;
  uid: string;
  presentando: boolean;
}

/** TS-03 · Un servidor STUN o TURN en el formato que entiende RTCPeerConnection. */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** TS-03 · En qué llamada está un socket, con qué cámara y micrófono y si presenta (Sprint 5). */
export interface EstadoLlamada extends EstadoMedios {
  roomId: string;
  presentando: boolean;
}

/** Lo que el cliente envía al servidor. */
export interface EventosCliente {
  "room:join": (datos: { roomId: string }, ack: Ack<SalaUnida>) => void;
  "room:leave": (datos: { roomId: string }, ack?: Ack<{ salaId: string }>) => void;
  "message:send": (datos: { roomId: string; texto: string }, ack: Ack<Mensaje>) => void;
  /** US-11 · Mensajes anteriores a `antesDe` (ISO), de a `limite` (máximo 50). */
  "history:before": (
    datos: { roomId: string; antesDe: string; limite?: number },
    ack: Ack<PaginaHistorial>
  ) => void;
  /** US-07 · El anfitrión avisa que ya eliminó la sala con DELETE /api/rooms/:id. */
  "room:closed": (datos: { roomId: string }, ack?: Ack<{ salaId: string }>) => void;
  /** TS-03 · Servidores STUN/TURN leídos de las variables de entorno. */
  "rtc:config": (datos: Record<string, never>, ack: Ack<{ iceServers: IceServer[] }>) => void;
  /** TS-03 · Entrar a la llamada de la sala (con cámara y micrófono apagados, solo ve y escucha). */
  "rtc:join": (datos: { roomId: string } & EstadoMedios, ack: Ack<{ peers: Peer[] }>) => void;
  /** TS-03 · Reenvía una oferta, una respuesta o un candidato ICE a otro participante. `signal` es opaco. */
  "rtc:signal": (datos: { roomId: string; to: string; signal: unknown }, ack: Ack<{ to: string }>) => void;
  /** TS-03 · US-13 · Avisa que se apagó o prendió la cámara o el micrófono. */
  "media:state": (datos: { roomId: string } & EstadoMedios, ack: Ack<EstadoMedios>) => void;
  /**
   * Sprint 5 · US-14 · Empezar (`presentando: true`) o dejar (`false`) de presentar la pantalla.
   * Solo una persona presenta a la vez por sala: si otra ya presenta responde `SCREEN_BUSY`.
   */
  "screen:state": (datos: { roomId: string; presentando: boolean }, ack: Ack<{ presentando: boolean }>) => void;
  /** TS-03 · Salir de la llamada (responde ok aunque no estuviera). */
  "rtc:leave": (datos: { roomId: string }, ack?: Ack<{ salaId: string }>) => void;
}

/** Lo que el servidor envía a los clientes. */
export interface EventosServidor {
  "message:new": (mensaje: Mensaje) => void;
  "presence:update": (presencia: Presencia) => void;
  /** US-07 · La sala ya no existe: el frontend avisa y lleva a «Mis salas». */
  "room:deleted": (datos: { salaId: string }) => void;
  /** TS-03 · Alguien entró a la llamada: los demás esperan su oferta. */
  "rtc:peer-joined": (peer: Peer) => void;
  /** TS-03 · Señalización de otro participante; solo la recibe el socket al que iba dirigida. */
  "rtc:signal": (datos: { from: string; signal: unknown }) => void;
  /** TS-03 · US-13 · Alguien apagó o prendió su cámara o micrófono. */
  "media:state": (datos: { peerId: string; uid: string } & EstadoMedios) => void;
  /**
   * Sprint 5 · US-14 · Alguien empezó o dejó de presentar. También llega `presentando: false` (antes de
   * `rtc:peer-left`) si quien presentaba sale de la llamada, cambia de sala o se le cae la conexión.
   */
  "screen:state": (datos: EstadoPantalla) => void;
  /** TS-03 · Alguien salió, cerró la pestaña o se cayó: hay que cerrar su conexión. */
  "rtc:peer-left": (datos: { peerId: string; uid: string }) => void;
}

export type EventosInternos = Record<string, never>;

/** Lo que queda guardado en cada socket después del handshake. */
export interface DatosSocket {
  usuario: UsuarioSocket;
  /** TS-03 · Solo existe mientras el socket está en una llamada. */
  llamada?: EstadoLlamada;
}