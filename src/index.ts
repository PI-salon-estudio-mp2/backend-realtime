import { createServer } from "node:http";
import express from "express";
import { env } from "./config/env";
import * as repositorioFirestore from "./repositories/rooms.repository";
import { autenticarSocket } from "./socket/auth";
import { construirIceServers } from "./socket/ice";
import { crearServidorSocket } from "./socket/servidor";

const app = express();
app.disable("x-powered-by");

app.get("/", (_req, res) => {
  res.json({
    service: "backend-realtime",
    status: "ok",
    descripcion: "Servidor Socket.IO del Salón de Estudio. Solo acepta conexiones con un ID token de Firebase.",
    documentacion: "https://github.com/PI-salon-estudio-mp2/backend-realtime/blob/main/docs/eventos-tiempo-real.md",
    eventos: {
      cliente: [
        "room:join", "room:leave", "message:send", "history:before", "room:closed",
        "rtc:config", "rtc:join", "rtc:signal", "media:state", "screen:state", "rtc:leave",
      ],
      servidor: [
        "message:new", "presence:update", "room:deleted",
        "rtc:peer-joined", "rtc:signal", "media:state", "screen:state", "rtc:peer-left",
      ],
    },
  });
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "backend-realtime" });
});

const httpServer = createServer(app);

// TS-03 · STUN/TURN para WebRTC. Solo se registra cuántos hay; las credenciales nunca se imprimen.
const iceServers = construirIceServers(env.ice);
console.log(
  `ICE: ${env.ice.stunUrls.length} URL de STUN y ${env.ice.turnUrls.length} de TURN` +
    (env.ice.turnUrls.length === 0 ? " (sin TURN: el video puede fallar entre redes distintas)" : "")
);
if (env.ice.turnUrls.length > 0 && (!env.ice.turnUsername || !env.ice.turnCredential)) {
  console.warn("TURN_URLS está definido pero faltan TURN_USERNAME o TURN_CREDENTIAL: se ignora el TURN.");
}

const io = crearServidorSocket(httpServer, {
  corsOrigins: env.corsOrigins,
  autenticar: autenticarSocket,
  repo: repositorioFirestore,
  iceServers,
});

httpServer.listen(env.port, () => {
  console.log(`backend-realtime escuchando en el puerto ${env.port}`);
});

// Un error inesperado en un evento no debe tumbar el proceso: si se cae, se cortan TODAS las llamadas
// de todas las salas. Se registra para revisarlo en los logs de Render.
process.on("unhandledRejection", (motivo) => {
  console.error("Promesa rechazada sin manejar:", motivo);
});

// Render envía SIGTERM al publicar una versión nueva: se cierran los sockets de forma ordenada para que
// cada navegador reconecte solo (y vuelva a su sala y a su llamada) contra la versión nueva.
process.on("SIGTERM", () => {
  console.log("SIGTERM: cerrando el servidor de tiempo real…");
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10_000).unref();
});
