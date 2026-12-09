/**
 * Sprint 5 · Prueba de estabilidad: una sesión de 4 personas durante 10 minutos.
 *
 * Conecta 4 clientes reales de Socket.IO a una sala y a su llamada y, durante la sesión, cada uno
 * prende y apaga la cámara y el micrófono, empieza y deja de presentar su pantalla, manda señales
 * WebRTC a los demás (del tamaño de una oferta SDP o un candidato ICE) y escribe en el chat. Al final
 * revisa que:
 *   - nadie se desconectó ni recibió rtc:peer-left (la llamada no se cayó),
 *   - todas las respuestas fueron ok (salvo SCREEN_BUSY, que es esperado),
 *   - nunca hubo dos personas presentando a la vez,
 *   - cada cliente ve a los demás exactamente con su estado real (cámara, micrófono y pantalla),
 *   - alguien que entra al final recibe en el ack de rtc:join el estado correcto de los 4.
 *
 * Uso:
 *   npm run prueba:sesion                      # local: levanta el servidor en memoria (sin Firebase), 10 min
 *   DURACION_MIN=1 npm run prueba:sesion       # más corta
 *   REALTIME_URL=https://backend-realtime-s7sh.onrender.com ROOM_ID=K7P2QX9M \
 *     TOKENS=<token1>,<token2>,<token3>,<token4> npm run prueba:sesion   # contra producción
 *
 * Contra producción hacen falta 4 ID tokens de Firebase de 4 cuentas (DevTools → Red → encabezado
 * Authorization de /api/users/me, sin «Bearer») y el ID de una sala de prueba. Los tokens duran 1 hora.
 * En producción no se escribe en el chat (para no llenar el historial de la sala), salvo con CHAT=1.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as conectarCliente, type Socket as SocketCliente } from "socket.io-client";
import { crearServidorSocket } from "../src/socket/servidor";
import type { Peer, Respuesta } from "../src/socket/eventos";
import { RepositorioFalso } from "../tests/fakes";

export interface OpcionesSesion {
  duracionMs: number;
  /** Cada cuánto actúa cada persona (ms, con algo de azar). */
  ritmoMs?: number;
  /** Producción: URL, sala y 4 tokens. Sin esto se levanta un servidor local en memoria. */
  url?: string;
  roomId?: string;
  tokens?: string[];
  chat?: boolean;
  /** Muestra el avance cada minuto. */
  avisar?: (texto: string) => void;
}

export interface ResultadoSesion {
  ok: boolean;
  duracionMs: number;
  acciones: { media: number; pantalla: number; pantallaOcupada: number; senales: number; mensajes: number };
  desconexiones: number;
  peerLeft: number;
  erroresAck: string[];
  inconsistencias: string[];
  maxPresentando: number;
  latenciaMs: { p50: number; p95: number; max: number };
}

type Estado = { camara: boolean; microfono: boolean; presentando: boolean };

interface Persona {
  nombre: string;
  socket: SocketCliente;
  real: Estado;
  /** Cómo ve esta persona a los demás (por peerId), solo con los eventos recibidos. */
  vista: Map<string, Estado>;
}

const SALA_LOCAL = "K7P2QX9M";
const NOMBRES = ["ana", "beto", "cami", "dani"];
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Una señal del tamaño de una oferta SDP real (~3 KB); el servidor no la lee. */
const SENAL = { c: "prueba", d: { type: "offer", sdp: "v=0\r\n".padEnd(3000, "a") } };

/** Servidor local con el mismo crearServidorSocket de producción, Firestore en memoria y login de prueba. */
async function servidorLocal() {
  const repo = new RepositorioFalso();
  repo.crearSala(SALA_LOCAL, "Sala de prueba", "uid-ana");
  for (const n of [...NOMBRES, "tarde"]) repo.perfiles.add(`uid-${n}`);
  const http = createServer();
  const io = crearServidorSocket(http, {
    corsOrigins: ["*"],
    repo,
    iceServers: [],
    autenticar: (socket, next) => {
      const token = String(socket.handshake.auth?.token ?? "");
      if (!token.startsWith("prueba-")) return next(new Error("UNAUTHORIZED"));
      const username = token.slice("prueba-".length);
      socket.data.usuario = { uid: `uid-${username}`, username, avatar: "azul" };
      next();
    },
  });
  await new Promise<void>((r) => http.listen(0, r));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    cerrar: () => new Promise<void>((r) => io.close(() => r())),
  };
}

export async function ejecutarSesion(op: OpcionesSesion): Promise<ResultadoSesion> {
  const local = op.url ? null : await servidorLocal();
  const url = op.url ?? local!.url;
  const roomId = op.roomId ?? SALA_LOCAL;
  const tokens = op.tokens ?? NOMBRES.map((n) => `prueba-${n}`);
  const chat = op.chat ?? !op.url;
  const ritmo = op.ritmoMs ?? 1500;
  const avisar = op.avisar ?? (() => undefined);

  const r: ResultadoSesion = {
    ok: false,
    duracionMs: op.duracionMs,
    acciones: { media: 0, pantalla: 0, pantallaOcupada: 0, senales: 0, mensajes: 0 },
    desconexiones: 0,
    peerLeft: 0,
    erroresAck: [],
    inconsistencias: [],
    maxPresentando: 0,
    latenciaMs: { p50: 0, p95: 0, max: 0 },
  };
  const latencias: number[] = [];
  let enCurso = true;

  /** Emite con ack, mide cuánto tarda y anota cualquier error inesperado. */
  async function pedir<T>(p: Persona, evento: string, datos: object, permitido: string[] = []): Promise<Respuesta<T> | null> {
    const inicio = performance.now();
    try {
      const res = (await p.socket.timeout(15_000).emitWithAck(evento, datos)) as Respuesta<T>;
      latencias.push(performance.now() - inicio);
      if (!res.ok && !permitido.includes(res.error.code)) r.erroresAck.push(`${p.nombre} ${evento}: ${res.error.code}`);
      return res;
    } catch {
      r.erroresAck.push(`${p.nombre} ${evento}: sin respuesta en 15 s`);
      return null;
    }
  }

  function conectar(token: string): Promise<SocketCliente> {
    return new Promise((resolve, reject) => {
      const socket = conectarCliente(url, { auth: { token }, transports: ["websocket"], reconnection: false });
      socket.once("connect", () => resolve(socket));
      socket.once("connect_error", (e) => reject(new Error(`No se pudo conectar: ${e.message}`)));
    });
  }

  // 1. Las 4 personas entran a la sala y a la llamada, una tras otra.
  const personas: Persona[] = [];
  for (let i = 0; i < 4; i++) {
    const socket = await conectar(tokens[i]);
    const p: Persona = { nombre: NOMBRES[i], socket, real: { camara: true, microfono: true, presentando: false }, vista: new Map() };
    socket.on("disconnect", (motivo) => {
      if (enCurso) {
        r.desconexiones++;
        r.inconsistencias.push(`${p.nombre} se desconectó: ${motivo}`);
      }
    });
    socket.on("rtc:peer-joined", (peer: Peer) => p.vista.set(peer.peerId, { camara: peer.camara, microfono: peer.microfono, presentando: peer.presentando }));
    socket.on("media:state", (d: { peerId: string; camara: boolean; microfono: boolean }) => {
      const v = p.vista.get(d.peerId);
      if (v) Object.assign(v, { camara: d.camara, microfono: d.microfono });
    });
    socket.on("screen:state", (d: { peerId: string; presentando: boolean }) => {
      const v = p.vista.get(d.peerId);
      if (v) v.presentando = d.presentando;
    });
    socket.on("rtc:peer-left", (d: { peerId: string }) => {
      if (enCurso) r.peerLeft++;
      p.vista.delete(d.peerId);
    });

    const sala = await pedir(p, "room:join", { roomId });
    if (!sala?.ok) throw new Error(`${p.nombre} no pudo entrar a la sala ${roomId}`);
    const llamada = await pedir<{ peers: Peer[] }>(p, "rtc:join", { roomId, camara: true, microfono: true });
    if (!llamada?.ok) throw new Error(`${p.nombre} no pudo entrar a la llamada`);
    for (const peer of llamada.data.peers) {
      if (personas.some((o) => o.socket.id === peer.peerId)) {
        p.vista.set(peer.peerId, { camara: peer.camara, microfono: peer.microfono, presentando: peer.presentando });
      }
    }
    personas.push(p);
  }
  avisar(`4 personas en la sala ${roomId} y en su llamada. Sesión de ${Math.round(op.duracionMs / 1000)} s…`);

  // 2. Durante la sesión cada persona hace algo cada ~ritmo ms.
  const fin = Date.now() + op.duracionMs;
  const dePorte = setInterval(() => {
    const quedan = Math.max(0, Math.round((fin - Date.now()) / 1000));
    avisar(`… quedan ${quedan} s · ${JSON.stringify(r.acciones)} · desconexiones: ${r.desconexiones}`);
  }, 60_000);

  async function actuar(p: Persona) {
    while (Date.now() < fin) {
      await esperar(ritmo / 2 + Math.random() * ritmo);
      if (Date.now() >= fin) break;
      const dado = Math.random();
      if (dado < 0.45) {
        // Prender o apagar la cámara o el micrófono (mientras presenta, la cámara se manda «encendida»).
        if (Math.random() < 0.5 && !p.real.presentando) p.real.camara = !p.real.camara;
        else p.real.microfono = !p.real.microfono;
        r.acciones.media++;
        await pedir(p, "media:state", { roomId, camara: p.real.camara, microfono: p.real.microfono });
      } else if (dado < 0.6) {
        const quiere = !p.real.presentando;
        r.acciones.pantalla++;
        const res = await pedir<{ presentando: boolean }>(p, "screen:state", { roomId, presentando: quiere }, ["SCREEN_BUSY"]);
        if (res?.ok) p.real.presentando = res.data.presentando;
        else if (res && !res.ok) r.acciones.pantallaOcupada++;
        r.maxPresentando = Math.max(r.maxPresentando, personas.filter((o) => o.real.presentando).length);
      } else if (dado < 0.9 || !chat) {
        const otros = personas.filter((o) => o !== p);
        const destino = otros[Math.floor(Math.random() * otros.length)];
        r.acciones.senales++;
        await pedir(p, "rtc:signal", { roomId, to: destino.socket.id, signal: SENAL });
      } else {
        r.acciones.mensajes++;
        await pedir(p, "message:send", { roomId, texto: `Mensaje de prueba de ${p.nombre}` });
      }
    }
  }
  await Promise.all(personas.map(actuar));
  clearInterval(dePorte);
  await esperar(1000); // que lleguen los últimos avisos

  // 3. Cada uno ve a los demás con su estado real.
  for (const p of personas) {
    for (const o of personas) {
      if (o === p) continue;
      const visto = p.vista.get(o.socket.id);
      if (!visto) r.inconsistencias.push(`${p.nombre} ya no ve a ${o.nombre}`);
      else if (JSON.stringify(visto) !== JSON.stringify(o.real)) {
        r.inconsistencias.push(`${p.nombre} ve a ${o.nombre} como ${JSON.stringify(visto)} y es ${JSON.stringify(o.real)}`);
      }
    }
  }

  // 4. Alguien que entra tarde recibe el estado de todos en el ack de rtc:join.
  const tokenTarde = op.url ? tokens[0] : "prueba-tarde";
  const tarde = await conectar(tokenTarde);
  const pTarde: Persona = { nombre: "tarde", socket: tarde, real: { camara: false, microfono: false, presentando: false }, vista: new Map() };
  await pedir(pTarde, "room:join", { roomId });
  const ack = await pedir<{ peers: Peer[] }>(pTarde, "rtc:join", { roomId, camara: false, microfono: false });
  if (ack?.ok) {
    for (const o of personas) {
      const peer = ack.data.peers.find((x) => x.peerId === o.socket.id);
      const visto = peer && { camara: peer.camara, microfono: peer.microfono, presentando: peer.presentando };
      if (JSON.stringify(visto) !== JSON.stringify(o.real)) {
        r.inconsistencias.push(`quien entra tarde ve a ${o.nombre} como ${JSON.stringify(visto)} y es ${JSON.stringify(o.real)}`);
      }
    }
  }
  enCurso = false;
  await pedir(pTarde, "rtc:leave", { roomId });
  tarde.disconnect();
  for (const p of personas) {
    await pedir(p, "rtc:leave", { roomId });
    p.socket.disconnect();
  }
  await local?.cerrar();

  latencias.sort((a, b) => a - b);
  const percentil = (q: number) => Math.round(latencias[Math.min(latencias.length - 1, Math.floor(q * latencias.length))] ?? 0);
  r.latenciaMs = { p50: percentil(0.5), p95: percentil(0.95), max: Math.round(latencias.at(-1) ?? 0) };
  r.ok = r.desconexiones === 0 && r.peerLeft === 0 && r.erroresAck.length === 0 && r.inconsistencias.length === 0 && r.maxPresentando <= 1;
  return r;
}

// Ejecución desde la terminal (npm run prueba:sesion).
if (require.main === module) {
  const minutos = Number(process.env.DURACION_MIN ?? 10);
  const tokens = process.env.TOKENS?.split(",").map((t) => t.trim()).filter(Boolean);
  if (process.env.REALTIME_URL && (!tokens || tokens.length < 4 || !process.env.ROOM_ID)) {
    console.error("Contra producción hacen falta ROOM_ID y TOKENS con 4 ID tokens separados por coma.");
    process.exit(2);
  }
  const inicio = new Date();
  console.log(`Sesión de 4 personas · ${minutos} min · ${process.env.REALTIME_URL ?? "servidor local en memoria"} · ${inicio.toISOString()}`);
  ejecutarSesion({
    duracionMs: minutos * 60_000,
    url: process.env.REALTIME_URL,
    roomId: process.env.ROOM_ID,
    tokens,
    chat: process.env.CHAT === "1" ? true : undefined,
    avisar: (t) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${t}`),
  })
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
      console.log(r.ok ? "✔ Sesión estable: sin desconexiones, sin errores y con el estado sincronizado." : "✖ La sesión tuvo problemas (ver arriba).");
      process.exit(r.ok ? 0 : 1);
    })
    .catch((e) => {
      console.error("✖ No se pudo ejecutar la sesión:", e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
