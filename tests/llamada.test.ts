/**
 * Pruebas de la señalización WebRTC (TS-03 · S4-C06): quién entra y sale de la llamada, a quién se
 * reenvía cada señal, estados de cámara y micrófono, cierre de conexiones y configuración STUN/TURN.
 * Se ejecutan con: npm test
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { IceServer, Peer, SalaUnida } from "../src/socket/eventos";
import { construirIceServers } from "../src/socket/ice";
import { MAX_SENAL_BYTES, registrarEventosDeLlamada } from "../src/socket/llamada.handlers";
import { registrarEventosDeSala, ServidorApp } from "../src/socket/salas.handlers";
import { IoFalso, RepositorioFalso, SocketFalso } from "./fakes";

// El socket falso solo tipa `usuario`; aquí leemos el estado de llamada que guarda el servidor.
const llamadaDe = (s: { data: object }) => (s.data as { llamada?: unknown }).llamada;

type Ok<T> = { ok: true; data: T };
type Fallo = { ok: false; error: { code: string; message: string } };

const SALA = "K7P2QX9M";
const OTRA_SALA = "ABCDEFGH";
const ANA = { uid: "uid-ana", username: "ana", avatar: "azul" }; // anfitriona
const BETO = { uid: "uid-beto", username: "beto", avatar: "verde" };
const CAMI = { uid: "uid-cami", username: "cami", avatar: "ocre" };
const DANI = { uid: "uid-dani", username: "dani", avatar: "rojo" };

const ICE: IceServer[] = [
  { urls: ["stun:stun.ejemplo.com:3478"] },
  { urls: ["turn:turn.ejemplo.com:3478"], username: "usuario", credential: "clave" },
];

let io: IoFalso;
let repo: RepositorioFalso;

function conectar(usuario: typeof ANA): SocketFalso {
  const socket = io.conectar(usuario);
  registrarEventosDeSala(io as unknown as ServidorApp, socket as never, repo);
  registrarEventosDeLlamada(io as unknown as ServidorApp, socket as never, { iceServers: ICE });
  return socket;
}

async function entrarASala(socket: SocketFalso, sala = SALA) {
  const r = await socket.emitir<Ok<SalaUnida> | Fallo>("room:join", { roomId: sala });
  assert.equal(r.ok, true, `no pudo entrar a la sala: ${JSON.stringify(r)}`);
}

async function entrarALlamada(socket: SocketFalso, sala = SALA, camara = true, microfono = true) {
  const r = await socket.emitir<Ok<{ peers: Peer[] }> | Fallo>("rtc:join", { roomId: sala, camara, microfono });
  assert.equal(r.ok, true, `no pudo entrar a la llamada: ${JSON.stringify(r)}`);
  return (r as Ok<{ peers: Peer[] }>).data.peers;
}

/** Conecta a la persona, la mete a la sala y a la llamada. */
async function enLlamada(usuario: typeof ANA, sala = SALA, camara = true, microfono = true) {
  const socket = conectar(usuario);
  await entrarASala(socket, sala);
  const peers = await entrarALlamada(socket, sala, camara, microfono);
  return { socket, peers };
}

/** Todos los datos de un evento que recibió el socket, en orden. */
function recibidos(socket: SocketFalso, evento: string): unknown[] {
  return socket.recibidos.filter(([nombre]) => nombre === evento).map(([, datos]) => datos);
}

beforeEach(() => {
  io = new IoFalso();
  repo = new RepositorioFalso();
  for (const u of [ANA, BETO, CAMI, DANI]) repo.perfiles.add(u.uid);
  repo.crearSala(SALA, "Cálculo Integral", ANA.uid);
  repo.crearSala(OTRA_SALA, "Física", CAMI.uid);
});

describe("Servidores STUN/TURN (rtc:config)", () => {
  it("responde los iceServers armados con las variables de entorno", async () => {
    const ana = conectar(ANA);
    const r = await ana.emitir<Ok<{ iceServers: IceServer[] }>>("rtc:config", {});
    assert.equal(r.ok, true);
    assert.deepEqual(r.data.iceServers, ICE);
  });

  it("construirIceServers incluye el TURN solo si hay URLs de TURN con usuario y clave", () => {
    const solo = construirIceServers({ stunUrls: ["stun:a:3478"], turnUrls: [], turnUsername: "u", turnCredential: "c" });
    assert.deepEqual(solo, [{ urls: ["stun:a:3478"] }]);

    const ambos = construirIceServers({
      stunUrls: ["stun:a:3478"],
      turnUrls: ["turn:b:3478", "turn:b:443"],
      turnUsername: "u",
      turnCredential: "c",
    });
    assert.deepEqual(ambos, [
      { urls: ["stun:a:3478"] },
      { urls: ["turn:b:3478", "turn:b:443"], username: "u", credential: "c" },
    ]);

    // Un TURN sin usuario o sin clave se omite: el navegador rechaza esa configuración completa.
    for (const faltante of [{ turnUsername: "" }, { turnCredential: "" }]) {
      const incompleto = construirIceServers({
        stunUrls: ["stun:a:3478"],
        turnUrls: ["turn:b:3478"],
        turnUsername: "u",
        turnCredential: "c",
        ...faltante,
      });
      assert.deepEqual(incompleto, [{ urls: ["stun:a:3478"] }]);
    }
  });
});

describe("Entrar a la llamada (rtc:join)", () => {
  it("exige haber entrado a la sala primero", async () => {
    const beto = conectar(BETO);
    const r = await beto.emitir<Fallo>("rtc:join", { roomId: SALA, camara: true, microfono: true });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "NOT_IN_ROOM");
  });

  it("rechaza un ID mal escrito y estados que no son verdadero o falso", async () => {
    const ana = conectar(ANA);
    await entrarASala(ana);
    const malId = await ana.emitir<Fallo>("rtc:join", { roomId: "xx", camara: true, microfono: true });
    assert.equal(malId.error.code, "VALIDATION_ERROR");
    const malEstado = await ana.emitir<Fallo>("rtc:join", { roomId: SALA, camara: "si", microfono: true });
    assert.equal(malEstado.error.code, "VALIDATION_ERROR");
    const sinEstado = await ana.emitir<Fallo>("rtc:join", { roomId: SALA });
    assert.equal(sinEstado.error.code, "VALIDATION_ERROR");
  });

  it("la primera persona recibe una lista vacía y la segunda ve a la primera", async () => {
    const ana = await enLlamada(ANA);
    assert.deepEqual(ana.peers, []);

    const beto = await enLlamada(BETO, SALA, false, true);
    assert.deepEqual(beto.peers, [
      { peerId: ana.socket.id, uid: ANA.uid, username: "ana", avatar: "azul", camara: true, microfono: true, presentando: false },
    ]);
  });

  it("avisa con rtc:peer-joined a los que ya estaban, con el estado de cámara y micrófono", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO, SALA, false, true);

    assert.deepEqual(recibidos(ana.socket, "rtc:peer-joined"), [
      { peerId: beto.socket.id, uid: BETO.uid, username: "beto", avatar: "verde", camara: false, microfono: true, presentando: false },
    ]);
    assert.equal(recibidos(beto.socket, "rtc:peer-joined").length, 0, "quien entra no se avisa a sí mismo");
  });

  it("con 4 personas que entran una tras otra, cada una ve a todas las anteriores", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = await enLlamada(CAMI);
    const dani = await enLlamada(DANI);

    assert.equal(beto.peers.length, 1);
    assert.equal(cami.peers.length, 2);
    assert.equal(dani.peers.length, 3);
    assert.deepEqual(
      dani.peers.map((p) => p.peerId).sort(),
      [ana.socket.id, beto.socket.id, cami.socket.id].sort()
    );
    // Los que ya estaban reciben un aviso por cada persona que entró después.
    assert.equal(recibidos(ana.socket, "rtc:peer-joined").length, 3);
    assert.equal(recibidos(beto.socket, "rtc:peer-joined").length, 2);
    assert.equal(recibidos(cami.socket, "rtc:peer-joined").length, 1);
  });

  it("dos personas que entran a la vez: una sola es la iniciadora de la conexión", async () => {
    const ana = conectar(ANA);
    const beto = conectar(BETO);
    await entrarASala(ana);
    await entrarASala(beto);
    const [rAna, rBeto] = await Promise.all([
      ana.emitir<Ok<{ peers: Peer[] }>>("rtc:join", { roomId: SALA, camara: true, microfono: true }),
      beto.emitir<Ok<{ peers: Peer[] }>>("rtc:join", { roomId: SALA, camara: true, microfono: true }),
    ]);
    // Exactamente una de las dos ve a la otra en su lista (esa es la que manda la oferta).
    assert.equal(rAna.data.peers.length + rBeto.data.peers.length, 1);
  });

  it("la misma cuenta en dos pestañas cuenta como dos participantes distintos", async () => {
    const ana = await enLlamada(ANA);
    const beto1 = await enLlamada(BETO);
    const beto2 = await enLlamada(BETO);

    assert.notEqual(beto1.socket.id, beto2.socket.id);
    const delSegundo = beto2.peers.filter((p) => p.uid === BETO.uid);
    assert.equal(delSegundo.length, 1);
    assert.equal(delSegundo[0].peerId, beto1.socket.id);
    assert.equal(recibidos(ana.socket, "rtc:peer-joined").length, 2);
  });

  it("las llamadas de salas distintas no se ven entre sí", async () => {
    await enLlamada(ANA, SALA);
    const cami = await enLlamada(CAMI, OTRA_SALA);
    assert.deepEqual(cami.peers, []);
  });

  it("quien está solo en el chat no aparece en la llamada", async () => {
    const ana = await enLlamada(ANA);
    const beto = conectar(BETO);
    await entrarASala(beto);
    assert.equal(recibidos(ana.socket, "rtc:peer-joined").length, 0);
    const cami = await enLlamada(CAMI);
    assert.deepEqual(cami.peers.map((p) => p.uid), [ANA.uid]);
  });

  it("si ya estaba en la llamada, primero se cierra la conexión anterior y luego entra como nuevo", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const antes = recibidos(ana.socket, "rtc:peer-joined").length;

    const peers = await entrarALlamada(beto.socket, SALA, false, false);
    assert.deepEqual(peers.map((p) => p.uid), [ANA.uid]);
    assert.deepEqual(recibidos(ana.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);
    const nuevos = recibidos(ana.socket, "rtc:peer-joined");
    assert.equal(nuevos.length, antes + 1);
    assert.deepEqual((nuevos.at(-1) as Peer).camara, false);
  });

  it("entrar a la llamada no mezcla la presencia del chat con los canales de llamada", async () => {
    await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await beto.socket.desconectar();
    for (const s of io.sockets) {
      for (const [evento, datos] of s.recibidos) {
        if (evento === "presence:update") {
          assert.equal((datos as { salaId: string }).salaId, SALA);
        }
      }
    }
  });
});

describe("Reenviar la señalización (rtc:signal)", () => {
  const OFERTA = { c: "conexion-1", d: { type: "offer", sdp: "v=0..." } };

  it("llega solo al participante indicado, con quién la envió", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = await enLlamada(CAMI);

    const r = await beto.socket.emitir<Ok<{ to: string }>>("rtc:signal", {
      roomId: SALA,
      to: ana.socket.id,
      signal: OFERTA,
    });
    assert.deepEqual(r, { ok: true, data: { to: ana.socket.id } });
    assert.deepEqual(recibidos(ana.socket, "rtc:signal"), [{ from: beto.socket.id, signal: OFERTA }]);
    assert.equal(recibidos(cami.socket, "rtc:signal").length, 0, "nadie más la recibe");
    assert.equal(recibidos(beto.socket, "rtc:signal").length, 0);
  });

  it("entrega la señal tal cual, sin leerla ni cambiarla", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const candidato = { c: "x", d: { candidate: { candidate: "candidate:1 1 udp 2122 192.168.1.5 5000 typ host", sdpMid: "0" } } };
    await beto.socket.emitir("rtc:signal", { roomId: SALA, to: ana.socket.id, signal: candidato });
    assert.deepEqual((recibidos(ana.socket, "rtc:signal")[0] as { signal: unknown }).signal, candidato);
  });

  it("PEER_NOT_FOUND si el destino está solo en el chat o no existe", async () => {
    const ana = await enLlamada(ANA);
    const cami = conectar(CAMI);
    await entrarASala(cami); // en la sala pero no en la llamada

    for (const to of [cami.id, "socket-que-no-existe"]) {
      const r = await ana.socket.emitir<Fallo>("rtc:signal", { roomId: SALA, to, signal: OFERTA });
      assert.equal(r.ok, false);
      assert.equal(r.error.code, "PEER_NOT_FOUND", `destino ${to}`);
    }
    assert.equal(recibidos(cami, "rtc:signal").length, 0);
  });

  it("PEER_NOT_FOUND si el destino ya salió de la llamada", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await ana.socket.desconectar();
    const r = await beto.socket.emitir<Fallo>("rtc:signal", { roomId: SALA, to: ana.socket.id, signal: OFERTA });
    assert.equal(r.error.code, "PEER_NOT_FOUND");
  });

  it("nunca llega a una llamada de otra sala", async () => {
    const ana = await enLlamada(ANA, SALA);
    const cami = await enLlamada(CAMI, OTRA_SALA);
    const r = await ana.socket.emitir<Fallo>("rtc:signal", { roomId: SALA, to: cami.socket.id, signal: OFERTA });
    assert.equal(r.error.code, "PEER_NOT_FOUND");
    assert.equal(recibidos(cami.socket, "rtc:signal").length, 0);
  });

  it("no deja enviar a quien no está en la llamada de esa sala", async () => {
    const ana = await enLlamada(ANA);
    const beto = conectar(BETO);
    await entrarASala(beto);
    const r = await beto.emitir<Fallo>("rtc:signal", { roomId: SALA, to: ana.socket.id, signal: OFERTA });
    assert.equal(r.error.code, "NOT_IN_ROOM");
    assert.equal(recibidos(ana.socket, "rtc:signal").length, 0);
  });

  it("rechaza destinos y señales mal formados, y señales de más de 64 KB", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const enviar = (extra: object) =>
      beto.socket.emitir<Fallo>("rtc:signal", { roomId: SALA, to: ana.socket.id, signal: OFERTA, ...extra });

    assert.equal((await enviar({ to: "" })).error.code, "VALIDATION_ERROR");
    assert.equal((await enviar({ to: 42 })).error.code, "VALIDATION_ERROR");
    assert.equal((await enviar({ signal: "texto" })).error.code, "VALIDATION_ERROR");
    assert.equal((await enviar({ signal: null })).error.code, "VALIDATION_ERROR");
    assert.equal((await enviar({ roomId: "xx" })).error.code, "VALIDATION_ERROR");

    const enorme = { c: "x", d: { sdp: "a".repeat(MAX_SENAL_BYTES + 1) } };
    assert.equal((await enviar({ signal: enorme })).error.code, "VALIDATION_ERROR");
    assert.equal(recibidos(ana.socket, "rtc:signal").length, 0);
  });

  it("no se puede enviar una señal a uno mismo", async () => {
    const ana = await enLlamada(ANA);
    const r = await ana.socket.emitir<Fallo>("rtc:signal", { roomId: SALA, to: ana.socket.id, signal: OFERTA });
    assert.equal(r.error.code, "PEER_NOT_FOUND");
  });
});

describe("Cámara y micrófono (media:state)", () => {
  it("avisa a los demás de la llamada y responde el estado guardado", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = conectar(CAMI);
    await entrarASala(cami); // solo chat: no debe enterarse

    const r = await beto.socket.emitir<Ok<{ camara: boolean; microfono: boolean }>>("media:state", {
      roomId: SALA,
      camara: false,
      microfono: true,
    });
    assert.deepEqual(r, { ok: true, data: { camara: false, microfono: true } });
    assert.deepEqual(recibidos(ana.socket, "media:state"), [
      { peerId: beto.socket.id, uid: BETO.uid, camara: false, microfono: true },
    ]);
    assert.equal(recibidos(beto.socket, "media:state").length, 0);
    assert.equal(recibidos(cami, "media:state").length, 0);
  });

  it("quien entra después ve el estado más reciente", async () => {
    const ana = await enLlamada(ANA);
    await ana.socket.emitir("media:state", { roomId: SALA, camara: false, microfono: false });
    const beto = await enLlamada(BETO);
    assert.equal(beto.peers[0].camara, false);
    assert.equal(beto.peers[0].microfono, false);
  });

  it("exige estar en la llamada y valores verdadero o falso", async () => {
    const beto = conectar(BETO);
    await entrarASala(beto);
    const fuera = await beto.emitir<Fallo>("media:state", { roomId: SALA, camara: true, microfono: true });
    assert.equal(fuera.error.code, "NOT_IN_ROOM");

    await entrarALlamada(beto);
    const mal = await beto.emitir<Fallo>("media:state", { roomId: SALA, camara: "no", microfono: true });
    assert.equal(mal.error.code, "VALIDATION_ERROR");
  });
});

describe("Salir de la llamada: se cierran las conexiones", () => {
  it("rtc:leave avisa a los demás con rtc:peer-left y deja de recibir señales", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = await enLlamada(CAMI);

    const r = await beto.socket.emitir<Ok<{ salaId: string }>>("rtc:leave", { roomId: SALA });
    assert.deepEqual(r, { ok: true, data: { salaId: SALA } });
    assert.deepEqual(recibidos(ana.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);
    assert.deepEqual(recibidos(cami.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);

    const intento = await ana.socket.emitir<Fallo>("rtc:signal", {
      roomId: SALA,
      to: beto.socket.id,
      signal: { c: "x", d: {} },
    });
    assert.equal(intento.error.code, "PEER_NOT_FOUND");
    // Sigue en la sala: el chat funciona.
    const msg = await beto.socket.emitir<Ok<unknown>>("message:send", { roomId: SALA, texto: "sigo aquí" });
    assert.equal(msg.ok, true);
  });

  it("rtc:leave responde ok aunque no estuviera en la llamada", async () => {
    const beto = conectar(BETO);
    await entrarASala(beto);
    const r = await beto.emitir<Ok<{ salaId: string }>>("rtc:leave", { roomId: SALA });
    assert.deepEqual(r, { ok: true, data: { salaId: SALA } });
  });

  it("room:leave también cierra la llamada", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await beto.socket.emitir("room:leave", { roomId: SALA });
    assert.deepEqual(recibidos(ana.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);
  });

  it("entrar a otra sala cierra la llamada de la anterior", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await entrarASala(beto.socket, OTRA_SALA);
    assert.deepEqual(recibidos(ana.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);
  });

  it("al cerrar la pestaña o perder la conexión, los demás dejan de ver a esa persona", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await beto.socket.desconectar();
    assert.deepEqual(recibidos(ana.socket, "rtc:peer-left"), [{ peerId: beto.socket.id, uid: BETO.uid }]);

    const cami = await enLlamada(CAMI);
    assert.deepEqual(cami.peers.map((p) => p.uid), [ANA.uid], "quien se fue ya no aparece en la lista");
  });

  it("al eliminar la sala, todos reciben rtc:peer-left de los demás y el canal queda vacío", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    repo.borrarSala(SALA);

    const r = await ana.socket.emitir<Ok<{ salaId: string }>>("room:closed", { roomId: SALA });
    assert.equal(r.ok, true);
    const deAna = recibidos(beto.socket, "rtc:peer-left") as { peerId: string }[];
    const deBeto = recibidos(ana.socket, "rtc:peer-left") as { peerId: string }[];
    assert.ok(deAna.some((p) => p.peerId === ana.socket.id));
    assert.ok(deBeto.some((p) => p.peerId === beto.socket.id));
    assert.equal(recibidos(beto.socket, "room:deleted").length, 1);
    assert.equal([...ana.socket.rooms].some((s) => s.startsWith("llamada:")), false);
    assert.equal([...beto.socket.rooms].some((s) => s.startsWith("llamada:")), false);
    assert.equal(llamadaDe(ana.socket), undefined, "ya no queda marcado como en llamada");
    assert.equal(llamadaDe(beto.socket), undefined);
  });

  it("entrar y salir en cualquier orden deja la llamada consistente", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await ana.socket.emitir("rtc:leave", { roomId: SALA });

    const cami = await enLlamada(CAMI);
    assert.deepEqual(cami.peers.map((p) => p.uid), [BETO.uid]);
    const dani = await enLlamada(DANI);
    assert.deepEqual(dani.peers.map((p) => p.uid).sort(), [BETO.uid, CAMI.uid]);

    await beto.socket.desconectar();
    const anaDeNuevo = await entrarALlamada(ana.socket);
    assert.deepEqual(anaDeNuevo.map((p) => p.uid).sort(), [CAMI.uid, DANI.uid]);
  });
});