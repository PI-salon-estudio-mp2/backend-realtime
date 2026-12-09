import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { DatosSocket, EventosCliente, EventosInternos, EventosServidor, IceServer } from "./eventos";
import { esCanalDeLlamada, registrarEventosDeLlamada } from "./llamada.handlers";
import { anunciarPresencia, registrarEventosDeSala, RepositorioSalas, ServidorApp } from "./salas.handlers";

type Middleware = Parameters<ServidorApp["use"]>[0];

/** Cuánto tiempo se guarda la sesión de un socket caído para recuperarla al reconectar. */
export const RECUPERACION_MS = 2 * 60 * 1000;

/**
 * Sprint 5 · Latido de la conexión. El servidor manda un ping cada 25 s y espera la respuesta hasta
 * 40 s (por defecto son 20 s). Así un corte corto de la red, o una pestaña en segundo plano mientras se
 * presenta otra ventana, no tumba el socket: si se cayera, el frontend tendría que rehacer toda la
 * llamada (rtc:join) y los demás verían salir y entrar a esa persona.
 */
export const PING_INTERVALO_MS = 25_000;
export const PING_ESPERA_MS = 40_000;

/**
 * Crea el servidor Socket.IO con su configuración. Lo usan src/index.ts (producción) y las pruebas.
 *
 * Reconexión: el cliente de Socket.IO reintenta solo (1 s, 2 s, … hasta 8 s) y, al volver,
 * el frontend emite otra vez room:join con la sala en la que estaba. Además, si la caída dura
 * menos de 2 minutos, connectionStateRecovery recupera las salas del socket y le reenvía los
 * mensajes que se perdió mientras estaba desconectado. El handshake (token) se vuelve a verificar.
 */
export function crearServidorSocket(
  httpServer: HttpServer,
  opciones: { corsOrigins: string[]; autenticar: Middleware; repo: RepositorioSalas; iceServers: IceServer[] }
): ServidorApp {
  const io = new Server<EventosCliente, EventosServidor, EventosInternos, DatosSocket>(httpServer, {
    cors: { origin: opciones.corsOrigins, methods: ["GET", "POST"] },
    connectionStateRecovery: { maxDisconnectionDuration: RECUPERACION_MS, skipMiddlewares: false },
    pingInterval: PING_INTERVALO_MS,
    pingTimeout: PING_ESPERA_MS,
  });

  // Handshake: sin ID token válido no hay conexión (también al reconectar).
  io.use(opciones.autenticar);

  io.on("connection", (socket) => {
    registrarEventosDeSala(io, socket, opciones.repo);
    registrarEventosDeLlamada(io, socket, { iceServers: opciones.iceServers });
    // Sesión recuperada: ya está en sus salas; los demás vuelven a verlo como presente.
    if (socket.recovered) {
      for (const salaId of socket.rooms) {
        // TS-03 · La llamada no se recupera: el frontend vuelve a hacer room:join y luego rtc:join.
        if (esCanalDeLlamada(salaId)) void socket.leave(salaId);
        else if (salaId !== socket.id) void anunciarPresencia(io, salaId);
      }
    }
  });

  return io;
}