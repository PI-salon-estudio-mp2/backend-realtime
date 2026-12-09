import type {
  DatosSocket,
  ErrorSocket,
  EstadoMedios,
  IceServer,
  Peer,
} from "./eventos";
import type { ServidorApp, SocketApp } from "./salas.handlers";
import { normalizarId, responderCon } from "./utilidades";

/**
 * TS-03 · Señalización WebRTC. El servidor NO toca el audio ni el video: solo reenvía los mensajes que
 * los navegadores necesitan para conectarse entre sí (ofertas, respuestas y candidatos ICE) y avisa
 * quién entra, quién sale, cómo tiene la cámara y el micrófono y quién presenta su pantalla (Sprint 5).
 * Contrato: docs/eventos-tiempo-real.md (secciones 6 y 7) y frontend/docs/video-webrtc.md.
 *
 * Cada sala tiene un canal de Socket.IO aparte, `llamada:<ID de la sala>`, con los sockets que están en
 * la llamada. Un socket puede estar en la sala (chat) sin estar en la llamada.
 */

export const PREFIJO_LLAMADA = "llamada:";
/** Tamaño máximo de `signal` (en bytes): evita que alguien use el servidor para reenviar archivos. */
export const MAX_SENAL_BYTES = 64 * 1024;

export const canalDeLlamada = (salaId: string) => `${PREFIJO_LLAMADA}${salaId}`;
export const esCanalDeLlamada = (nombre: string) => nombre.startsWith(PREFIJO_LLAMADA);

const ERRORES = {
  idInvalido: { code: "VALIDATION_ERROR", message: "El ID de la sala tiene 8 caracteres: letras y números, sin espacios." },
  fueraDeSala: { code: "NOT_IN_ROOM", message: "Primero tienes que entrar a la sala." },
  estadoInvalido: { code: "VALIDATION_ERROR", message: "Indica si la cámara y el micrófono están encendidos o apagados." },
  destinoInvalido: { code: "VALIDATION_ERROR", message: "Falta indicar a quién va dirigida la señal de video." },
  senalInvalida: { code: "VALIDATION_ERROR", message: "La señal de video no es válida." },
  senalGrande: { code: "VALIDATION_ERROR", message: "La señal de video es demasiado grande." },
  peerNoExiste: { code: "PEER_NOT_FOUND", message: "Esa persona ya no está en la llamada." },
  pantallaInvalida: { code: "VALIDATION_ERROR", message: "Indica si empiezas o dejas de presentar tu pantalla." },
  servidor: { code: "SERVER_UNAVAILABLE", message: "No se pudo conectar el video. Inténtalo de nuevo." },
} satisfies Record<string, ErrorSocket>;

/** Lo mínimo que se necesita de un socket (propio o remoto, el de fetchSockets) para describirlo. */
type ConDatos = { id: string; data: DatosSocket };

/** El participante tal como lo reciben los demás en `rtc:peer-joined` y en la lista `peers`. */
export function peerDe(socket: ConDatos): Peer {
  const { uid, username, avatar } = socket.data.usuario;
  return {
    peerId: socket.id,
    uid,
    username,
    avatar,
    camara: socket.data.llamada?.camara ?? false,
    microfono: socket.data.llamada?.microfono ?? false,
    presentando: socket.data.llamada?.presentando ?? false,
  };
}

function leerEstado(datos: unknown): EstadoMedios | null {
  const { camara, microfono } = (datos ?? {}) as Partial<EstadoMedios>;
  return typeof camara === "boolean" && typeof microfono === "boolean" ? { camara, microfono } : null;
}

/** US-14 · El texto de SCREEN_BUSY dice quién está presentando (mismo texto que muestra el frontend). */
function pantallaOcupada(username: string): ErrorSocket {
  const quien = username ? `@${username}` : "Otra persona";
  return {
    code: "SCREEN_BUSY",
    message: `${quien} está presentando. Cuando termine, podrás compartir tu pantalla.`,
  };
}

/** Cuántos bytes ocupa `signal` al viajar como JSON; null si no se puede medir. */
function tamanoDe(signal: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(signal));
  } catch {
    return null;
  }
}

/**
 * Cada canal atiende de a un `rtc:join` por vez. Así dos personas que entran casi a la vez no se
 * pierden de vista (cada una ve a la otra en su lista o la otra la ve a ella, nunca ninguna ni las
 * dos) y nunca se mandan dos ofertas cruzadas.
 */
const colasDeEntrada = new Map<string, Promise<void>>();

function enSerie<T>(canal: string, tarea: () => Promise<T>): Promise<T> {
  const resultado = (colasDeEntrada.get(canal) ?? Promise.resolve()).then(tarea);
  const cola = resultado.then(
    () => undefined,
    () => undefined
  );
  colasDeEntrada.set(canal, cola);
  void cola.then(() => {
    if (colasDeEntrada.get(canal) === cola) colasDeEntrada.delete(canal);
  });
  return resultado;
}

/**
 * Saca al socket de la llamada (de la de `salaId`, o de la que esté si no se indica) y avisa a los
 * demás con `rtc:peer-left` para que cierren esa conexión. Devuelve true si estaba en una llamada.
 * La usan rtc:leave, room:leave, el cambio de sala, un nuevo rtc:join y la desconexión.
 * US-14 · Si estaba presentando, antes avisa `screen:state { presentando: false }`: así la pantalla
 * deja de ser el recuadro principal aunque quien presentaba se haya caído sin avisar.
 */
export function salirDeLlamada(socket: SocketApp, salaId?: string): boolean {
  const canales = [...socket.rooms].filter(
    (sala) => esCanalDeLlamada(sala) && (salaId === undefined || sala === canalDeLlamada(salaId))
  );
  const { uid } = socket.data.usuario;
  for (const canal of canales) {
    void socket.leave(canal);
    if (socket.data.llamada?.presentando) {
      socket.to(canal).emit("screen:state", { peerId: socket.id, uid, presentando: false });
    }
    socket.to(canal).emit("rtc:peer-left", { peerId: socket.id, uid });
  }
  if (canales.length > 0) delete socket.data.llamada;
  return canales.length > 0;
}

/**
 * La sala se eliminó: todos los que estaban en su llamada reciben `rtc:peer-left` de los demás y el
 * canal queda vacío. Lo usa cerrarSala (room:closed y message:send en una sala borrada).
 */
export async function cerrarLlamada(io: ServidorApp, salaId: string) {
  const canal = canalDeLlamada(salaId);
  const enLlamada = await io.in(canal).fetchSockets();
  for (const s of enLlamada) io.to(canal).emit("rtc:peer-left", { peerId: s.id, uid: s.data.usuario.uid });
  io.in(canal).socketsLeave(canal);
  for (const s of enLlamada) delete s.data.llamada;
}

export function registrarEventosDeLlamada(
  io: ServidorApp,
  socket: SocketApp,
  opciones: { iceServers: IceServer[] }
) {
  /** STUN y TURN desde las variables de entorno: las credenciales nunca llegan al código del frontend. */
  socket.on("rtc:config", (_datos, ack) => {
    responderCon<{ iceServers: IceServer[] }>(ack)({ ok: true, data: { iceServers: opciones.iceServers } });
  });

  /**
   * Entrar a la llamada de la sala. Exige estar ya en la sala (como message:send). Responde con los
   * OTROS sockets que ya estaban en la llamada (quien entra es el iniciador de cada conexión) y avisa
   * con `rtc:peer-joined` a esos mismos, antes de responder.
   *
   * Primero entra al canal y después consulta quién está (sin contarse a sí mismo); las entradas de
   * una misma sala se atienden de a una (ver enSerie).
   */
  socket.on("rtc:join", async (datos, ack) => {
    const responder = responderCon<{ peers: Peer[] }>(ack);
    const id = normalizarId(datos?.roomId);
    if (!id) return responder({ ok: false, error: ERRORES.idInvalido });
    if (!socket.rooms.has(id)) return responder({ ok: false, error: ERRORES.fueraDeSala });
    const estado = leerEstado(datos);
    if (!estado) return responder({ ok: false, error: ERRORES.estadoInvalido });

    const canal = canalDeLlamada(id);
    try {
      const peers = await enSerie(canal, async () => {
        // Si ya estaba en la llamada (por ejemplo, volvió a activar la cámara), primero se cierra su
        // conexión anterior y luego se trata como alguien nuevo.
        salirDeLlamada(socket);

        socket.data.llamada = { roomId: id, ...estado, presentando: false };
        await socket.join(canal);
        const enLlamada = await io.in(canal).fetchSockets();
        socket.to(canal).emit("rtc:peer-joined", peerDe(socket));
        return enLlamada.filter((s) => s.id !== socket.id).map(peerDe);
      });
      return responder({ ok: true, data: { peers } });
    } catch (error) {
      console.error(`Error al entrar a la llamada de la sala ${id}:`, error);
      return responder({ ok: false, error: ERRORES.servidor });
    }
  });

  /**
   * Reenvía la señalización SOLO al participante `to`, y solo si los dos están en la llamada de esa
   * sala. El contenido de `signal` no se lee: se entrega tal cual (con un tope de tamaño).
   */
  socket.on("rtc:signal", async (datos, ack) => {
    const responder = responderCon<{ to: string }>(ack);
    const id = normalizarId(datos?.roomId);
    if (!id) return responder({ ok: false, error: ERRORES.idInvalido });
    const canal = canalDeLlamada(id);
    if (!socket.rooms.has(canal)) return responder({ ok: false, error: ERRORES.fueraDeSala });

    const destino = datos?.to;
    if (typeof destino !== "string" || !destino) return responder({ ok: false, error: ERRORES.destinoInvalido });
    const signal = datos?.signal;
    if (typeof signal !== "object" || signal === null) return responder({ ok: false, error: ERRORES.senalInvalida });
    const bytes = tamanoDe(signal);
    if (bytes === null) return responder({ ok: false, error: ERRORES.senalInvalida });
    if (bytes > MAX_SENAL_BYTES) return responder({ ok: false, error: ERRORES.senalGrande });

    try {
      const enLlamada = await io.in(canal).fetchSockets();
      if (destino === socket.id || !enLlamada.some((s) => s.id === destino)) {
        return responder({ ok: false, error: ERRORES.peerNoExiste });
      }
      io.to(destino).emit("rtc:signal", { from: socket.id, signal });
      return responder({ ok: true, data: { to: destino } });
    } catch (error) {
      console.error(`Error al reenviar la señal en la sala ${id}:`, error);
      return responder({ ok: false, error: ERRORES.servidor });
    }
  });

  /**
   * US-13 · Cámara o micrófono encendido/apagado: se guarda y se avisa a todos los demás de la llamada.
   * Si el estado no cambió (doble clic, reintento) responde ok sin reenviar nada. Es síncrono: los
   * cambios de un mismo socket se guardan y se reenvían en el orden en que llegan.
   */
  socket.on("media:state", (datos, ack) => {
    const responder = responderCon<EstadoMedios>(ack);
    const id = normalizarId(datos?.roomId);
    if (!id) return responder({ ok: false, error: ERRORES.idInvalido });
    const canal = canalDeLlamada(id);
    const llamada = socket.data.llamada;
    if (!socket.rooms.has(canal) || !llamada) return responder({ ok: false, error: ERRORES.fueraDeSala });
    const estado = leerEstado(datos);
    if (!estado) return responder({ ok: false, error: ERRORES.estadoInvalido });

    const cambio = llamada.camara !== estado.camara || llamada.microfono !== estado.microfono;
    socket.data.llamada = { ...llamada, ...estado };
    if (cambio) socket.to(canal).emit("media:state", { peerId: socket.id, uid: socket.data.usuario.uid, ...estado });
    return responder({ ok: true, data: estado });
  });

  /**
   * US-14 · Empezar o dejar de presentar la pantalla. Una sola persona presenta por sala: si otra ya
   * presenta, responde SCREEN_BUSY. Usa la misma cola que rtc:join, así que si dos lo piden a la vez,
   * gana la primera. Repetir el estado actual responde ok sin avisar a nadie.
   */
  socket.on("screen:state", async (datos, ack) => {
    const responder = responderCon<{ presentando: boolean }>(ack);
    const id = normalizarId(datos?.roomId);
    if (!id) return responder({ ok: false, error: ERRORES.idInvalido });
    const canal = canalDeLlamada(id);
    if (!socket.rooms.has(canal) || !socket.data.llamada) return responder({ ok: false, error: ERRORES.fueraDeSala });
    const presentando = datos?.presentando;
    if (typeof presentando !== "boolean") return responder({ ok: false, error: ERRORES.pantallaInvalida });

    try {
      const error = await enSerie(canal, async () => {
        const llamada = socket.data.llamada;
        // Salió de la llamada mientras esperaba su turno.
        if (!llamada || !socket.rooms.has(canal)) return ERRORES.fueraDeSala;
        if (llamada.presentando === presentando) return null;
        if (presentando) {
          const enLlamada = await io.in(canal).fetchSockets();
          const otro = enLlamada.find((s) => s.id !== socket.id && s.data.llamada?.presentando);
          if (otro) return pantallaOcupada(otro.data.usuario.username);
          if (!socket.rooms.has(canal) || socket.data.llamada !== llamada) return ERRORES.fueraDeSala;
        }
        socket.data.llamada = { ...llamada, presentando };
        socket.to(canal).emit("screen:state", { peerId: socket.id, uid: socket.data.usuario.uid, presentando });
        return null;
      });
      if (error) return responder({ ok: false, error });
      return responder({ ok: true, data: { presentando } });
    } catch (error) {
      console.error(`Error al cambiar la presentación en la sala ${id}:`, error);
      return responder({ ok: false, error: ERRORES.servidor });
    }
  });

  /** Salir de la llamada (sigue en la sala y en el chat). Responde ok aunque no estuviera. */
  socket.on("rtc:leave", (datos, ack) => {
    const responder = responderCon<{ salaId: string }>(ack);
    const id = normalizarId(datos?.roomId);
    if (id) salirDeLlamada(socket, id);
    return responder({ ok: true, data: { salaId: id ?? "" } });
  });

  // Cerrar la pestaña o perder la conexión también cierra la llamada: los demás dejan de ver a esa persona.
  socket.on("disconnecting", () => {
    salirDeLlamada(socket);
  });
}