/**
 * Pruebas del Sprint 5 (US-13 · US-14): estados de cámara y micrófono para todos, estado completo para
 * quien entra tarde, presentar la pantalla (una persona a la vez) y prender/apagar muchas veces sin que
 * se caiga la llamada. Contrato: docs/eventos-tiempo-real.md, sección 7. Se ejecutan con: npm test
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { Peer, SalaUnida } from "../src/socket/eventos";
import { registrarEventosDeLlamada } from "../src/socket/llamada.handlers";
import { registrarEventosDeSala, ServidorApp } from "../src/socket/salas.handlers";
import { IoFalso, RepositorioFalso, SocketFalso } from "./fakes";

type Ok<T> = { ok: true; data: T };
type Fallo = { ok: false; error: { code: string; message: string } };

const SALA = "K7P2QX9M";
const OTRA_SALA = "ABCDEFGH";
const ANA = { uid: "uid-ana", username: "ana", avatar: "azul" };
const BETO = { uid: "uid-beto", username: "beto", avatar: "verde" };
const CAMI = { uid: "uid-cami", username: "cami", avatar: "ocre" };
const DANI = { uid: "uid-dani", username: "dani", avatar: "rojo" };

let io: IoFalso;
let repo: RepositorioFalso;

function conectar(usuario: typeof ANA): SocketFalso {
  const socket = io.conectar(usuario);
  registrarEventosDeSala(io as unknown as ServidorApp, socket as never, repo);
  registrarEventosDeLlamada(io as unknown as ServidorApp, socket as never, { iceServers: [] });
  return socket;
}

async function enLlamada(usuario: typeof ANA, sala = SALA, camara = true, microfono = true) {
  const socket = conectar(usuario);
  const r = await socket.emitir<Ok<SalaUnida> | Fallo>("room:join", { roomId: sala });
  assert.equal(r.ok, true);
  const j = await socket.emitir<Ok<{ peers: Peer[] }>>("rtc:join", { roomId: sala, camara, microfono });
  assert.equal(j.ok, true);
  return { socket, peers: j.data.peers };
}

const presentar = (s: SocketFalso, presentando: boolean, roomId = SALA) =>
  s.emitir<Ok<{ presentando: boolean }> | Fallo>("screen:state", { roomId, presentando });

function recibidos(socket: SocketFalso, evento: string): unknown[] {
  return socket.recibidos.filter(([nombre]) => nombre === evento).map(([, datos]) => datos);
}

/** Lo que cada evento dejó en el socket, en orden: [evento, datos]. */
function eventosDeVideo(socket: SocketFalso) {
  return socket.recibidos.filter(([n]) => n === "screen:state" || n === "rtc:peer-left");
}

beforeEach(() => {
  io = new IoFalso();
  repo = new RepositorioFalso();
  for (const u of [ANA, BETO, CAMI, DANI]) repo.perfiles.add(u.uid);
  repo.crearSala(SALA, "Cálculo Integral", ANA.uid);
  repo.crearSala(OTRA_SALA, "Física", CAMI.uid);
});

describe("US-13 · El servidor avisa a todos los cambios de cámara y micrófono", () => {
  it("con 4 personas, cada cambio llega a las otras 3 (no a quien lo hizo)", async () => {
    const todos = [await enLlamada(ANA), await enLlamada(BETO), await enLlamada(CAMI), await enLlamada(DANI)];
    const [ana, ...demas] = todos;
    await ana.socket.emitir("media:state", { roomId: SALA, camara: false, microfono: true });

    for (const otro of demas) {
      assert.deepEqual(recibidos(otro.socket, "media:state"), [
        { peerId: ana.socket.id, uid: ANA.uid, camara: false, microfono: true },
      ]);
    }
    assert.equal(recibidos(ana.socket, "media:state").length, 0);
  });

  it("repetir el mismo estado responde ok y no reenvía nada", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const r = await ana.socket.emitir<Ok<unknown>>("media:state", { roomId: SALA, camara: true, microfono: true });
    assert.equal(r.ok, true);
    assert.equal(recibidos(beto.socket, "media:state").length, 0);
  });

  it("quien entra tarde recibe en el ack el estado de todos: cámara, micrófono y quién presenta", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = await enLlamada(CAMI);
    await ana.socket.emitir("media:state", { roomId: SALA, camara: true, microfono: false });
    await beto.socket.emitir("media:state", { roomId: SALA, camara: false, microfono: true });
    await presentar(cami.socket, true);

    const dani = await enLlamada(DANI, SALA, false, false);
    const porUid = Object.fromEntries(dani.peers.map((p) => [p.uid, p]));
    assert.deepEqual(
      { camara: porUid[ANA.uid].camara, microfono: porUid[ANA.uid].microfono, presentando: porUid[ANA.uid].presentando },
      { camara: true, microfono: false, presentando: false }
    );
    assert.deepEqual(
      { camara: porUid[BETO.uid].camara, microfono: porUid[BETO.uid].microfono, presentando: porUid[BETO.uid].presentando },
      { camara: false, microfono: true, presentando: false }
    );
    assert.equal(porUid[CAMI.uid].presentando, true);

    // Y los que ya estaban ven a Dani con su estado real desde que entra.
    const deDani = recibidos(ana.socket, "rtc:peer-joined").at(-1) as Peer;
    assert.deepEqual(
      { uid: deDani.uid, camara: deDani.camara, microfono: deDani.microfono, presentando: deDani.presentando },
      { uid: DANI.uid, camara: false, microfono: false, presentando: false }
    );
  });

  it("prender y apagar 50 veces seguidas: todos terminan con el último estado y la llamada sigue", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    let estado = { camara: true, microfono: true };
    for (let i = 0; i < 50; i++) {
      estado = i % 2 === 0 ? { camara: !estado.camara, microfono: estado.microfono } : { camara: estado.camara, microfono: !estado.microfono };
      const r = await ana.socket.emitir<Ok<unknown>>("media:state", { roomId: SALA, ...estado });
      assert.equal(r.ok, true);
    }
    const ultimo = recibidos(beto.socket, "media:state").at(-1) as { camara: boolean; microfono: boolean };
    assert.deepEqual({ camara: ultimo.camara, microfono: ultimo.microfono }, estado);
    assert.equal(recibidos(beto.socket, "media:state").length, 50, "un aviso por cambio, en orden");
    assert.equal(recibidos(beto.socket, "rtc:peer-left").length, 0, "nadie sale de la llamada");
    assert.equal(recibidos(ana.socket, "rtc:peer-left").length, 0);
    const cami = await enLlamada(CAMI);
    const anaVista = cami.peers.find((p) => p.uid === ANA.uid)!;
    assert.deepEqual({ camara: anaVista.camara, microfono: anaVista.microfono }, estado);
  });
});

describe("US-14 · Presentar la pantalla (screen:state)", () => {
  it("avisa a los demás de la llamada (no al chat ni a otras salas) y responde el estado", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const soloChat = conectar(DANI);
    await soloChat.emitir("room:join", { roomId: SALA });
    const otraSala = await enLlamada(CAMI, OTRA_SALA);

    const r = await presentar(ana.socket, true);
    assert.deepEqual(r, { ok: true, data: { presentando: true } });
    assert.deepEqual(recibidos(beto.socket, "screen:state"), [{ peerId: ana.socket.id, uid: ANA.uid, presentando: true }]);
    assert.equal(recibidos(ana.socket, "screen:state").length, 0);
    assert.equal(recibidos(soloChat, "screen:state").length, 0);
    assert.equal(recibidos(otraSala.socket, "screen:state").length, 0);

    const fin = await presentar(ana.socket, false);
    assert.deepEqual(fin, { ok: true, data: { presentando: false } });
    assert.deepEqual(recibidos(beto.socket, "screen:state").at(-1), { peerId: ana.socket.id, uid: ANA.uid, presentando: false });
  });

  it("solo una persona presenta a la vez: la segunda recibe SCREEN_BUSY con el nombre de quien presenta", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await presentar(ana.socket, true);

    const r = (await presentar(beto.socket, true)) as Fallo;
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "SCREEN_BUSY");
    assert.match(r.error.message, /@ana está presentando/);
    assert.equal(recibidos(ana.socket, "screen:state").length, 0, "a nadie se le avisa un intento rechazado");

    // Cuando Ana termina, Beto ya puede presentar.
    await presentar(ana.socket, false);
    const otraVez = await presentar(beto.socket, true);
    assert.equal(otraVez.ok, true);
  });

  it("si dos piden presentar al mismo tiempo, solo una lo consigue", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const cami = await enLlamada(CAMI);
    const respuestas = await Promise.all([presentar(ana.socket, true), presentar(beto.socket, true), presentar(cami.socket, true)]);
    assert.equal(respuestas.filter((r) => r.ok).length, 1);
    assert.equal(respuestas.filter((r) => !r.ok && r.error.code === "SCREEN_BUSY").length, 2);
  });

  it("repetir el mismo estado responde ok y no reenvía nada", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    assert.equal((await presentar(ana.socket, false)).ok, true);
    await presentar(ana.socket, true);
    assert.equal((await presentar(ana.socket, true)).ok, true);
    assert.equal(recibidos(beto.socket, "screen:state").length, 1);
  });

  it("presentar no toca la llamada: sin rtc:peer-left ni rtc:peer-joined, y las señales siguen llegando", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    const antes = beto.socket.recibidos.length;
    for (let i = 0; i < 20; i++) await presentar(ana.socket, i % 2 === 0);
    const nuevos = beto.socket.recibidos.slice(antes).map(([n]) => n);
    assert.ok(nuevos.every((n) => n === "screen:state"), `solo screen:state, llegó: ${[...new Set(nuevos)]}`);
    assert.equal(nuevos.length, 20);

    const s = await ana.socket.emitir<Ok<unknown>>("rtc:signal", { roomId: SALA, to: beto.socket.id, signal: { c: "x", d: {} } });
    assert.equal(s.ok, true);
  });

  it("valida los datos y exige estar en la llamada de esa sala", async () => {
    const ana = await enLlamada(ANA);
    assert.equal(((await ana.socket.emitir("screen:state", { roomId: SALA, presentando: "sí" })) as Fallo).error.code, "VALIDATION_ERROR");
    assert.equal(((await ana.socket.emitir("screen:state", { roomId: "mal", presentando: true })) as Fallo).error.code, "VALIDATION_ERROR");
    assert.equal(((await presentar(ana.socket, true, OTRA_SALA)) as Fallo).error.code, "NOT_IN_ROOM");

    const soloChat = conectar(BETO);
    await soloChat.emitir("room:join", { roomId: SALA });
    assert.equal(((await presentar(soloChat, true)) as Fallo).error.code, "NOT_IN_ROOM");
  });

  it("presentar no cambia el estado de cámara y micrófono, ni al revés", async () => {
    const ana = await enLlamada(ANA, SALA, true, false);
    await presentar(ana.socket, true);
    await ana.socket.emitir("media:state", { roomId: SALA, camara: true, microfono: true });
    const beto = await enLlamada(BETO);
    const vista = beto.peers[0];
    assert.deepEqual({ camara: vista.camara, microfono: vista.microfono, presentando: vista.presentando }, {
      camara: true,
      microfono: true,
      presentando: true,
    });
  });
});

describe("US-14 · Si quien presenta se va, todos dejan de verlo presentando", () => {
  const casos: [string, (s: SocketFalso) => Promise<unknown>][] = [
    ["cierra la pestaña o pierde la conexión", (s) => s.desconectar()],
    ["sale de la llamada (rtc:leave)", (s) => s.emitir("rtc:leave", { roomId: SALA })],
    ["sale de la sala (room:leave)", (s) => s.emitir("room:leave", { roomId: SALA })],
    ["entra a otra sala", (s) => s.emitir("room:join", { roomId: OTRA_SALA })],
    ["vuelve a entrar a la llamada (rtc:join)", (s) => s.emitir("rtc:join", { roomId: SALA, camara: true, microfono: true })],
  ];
  for (const [caso, accion] of casos) {
    it(`${caso}: screen:state false y después rtc:peer-left`, async () => {
      const ana = await enLlamada(ANA);
      const beto = await enLlamada(BETO);
      await presentar(ana.socket, true);
      await accion(ana.socket);

      const eventos = eventosDeVideo(beto.socket);
      assert.deepEqual(eventos.slice(-2), [
        ["screen:state", { peerId: ana.socket.id, uid: ANA.uid, presentando: false }],
        ["rtc:peer-left", { peerId: ana.socket.id, uid: ANA.uid }],
      ]);
      // La sala queda libre: otra persona ya puede presentar.
      assert.equal((await presentar(beto.socket, true)).ok, true);
    });
  }

  it("quien no presentaba sale sin screen:state (solo rtc:peer-left)", async () => {
    const ana = await enLlamada(ANA);
    const beto = await enLlamada(BETO);
    await beto.socket.desconectar();
    assert.equal(recibidos(ana.socket, "screen:state").length, 0);
    assert.equal(recibidos(ana.socket, "rtc:peer-left").length, 1);
  });

  it("al volver a entrar, entra con presentando: false", async () => {
    const ana = await enLlamada(ANA);
    await presentar(ana.socket, true);
    await ana.socket.emitir("rtc:join", { roomId: SALA, camara: true, microfono: true });
    const beto = await enLlamada(BETO);
    assert.equal(beto.peers[0].presentando, false);
  });
});

describe("Sesión de 4 personas con todo a la vez", () => {
  it("cámaras, micrófonos y pantallas en cualquier orden: todos terminan viendo lo mismo", async () => {
    const personas = [await enLlamada(ANA), await enLlamada(BETO), await enLlamada(CAMI), await enLlamada(DANI)];
    const real = new Map(personas.map((p) => [p.socket.id, { camara: true, microfono: true, presentando: false }]));
    let semilla = 7;
    const azar = (n: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2 ** 31;
      return semilla % n;
    };

    for (let paso = 0; paso < 400; paso++) {
      const p = personas[azar(4)];
      const estado = real.get(p.socket.id)!;
      const accion = azar(3);
      if (accion === 0) estado.camara = !estado.camara;
      if (accion === 1) estado.microfono = !estado.microfono;
      if (accion < 2) {
        const r = await p.socket.emitir<Ok<unknown>>("media:state", { roomId: SALA, camara: estado.camara, microfono: estado.microfono });
        assert.equal(r.ok, true);
      } else {
        const r = await presentar(p.socket, !estado.presentando);
        if (r.ok) estado.presentando = r.data.presentando;
        else assert.equal(r.error.code, "SCREEN_BUSY");
      }
      assert.ok([...real.values()].filter((e) => e.presentando).length <= 1, "nunca hay dos presentando");
    }

    // Cada uno reconstruye el estado de los demás solo con los eventos que recibió.
    for (const yo of personas) {
      const visto = new Map<string, { camara: boolean; microfono: boolean; presentando: boolean }>();
      for (const otro of personas) if (otro !== yo) visto.set(otro.socket.id, { camara: true, microfono: true, presentando: false });
      for (const [evento, datos] of yo.socket.recibidos) {
        const d = datos as { peerId: string; camara?: boolean; microfono?: boolean; presentando?: boolean };
        const v = visto.get(d.peerId);
        if (!v) continue;
        if (evento === "media:state") Object.assign(v, { camara: d.camara, microfono: d.microfono });
        if (evento === "screen:state") v.presentando = d.presentando!;
      }
      for (const [peerId, v] of visto) assert.deepEqual(v, real.get(peerId), `${yo.socket.data.usuario.username} ve mal a ${peerId}`);
      assert.equal(recibidos(yo.socket, "rtc:peer-left").length, 0, "nadie se cae de la llamada");
    }
  });
});
