/**
 * Sprint 5 · Versión corta (5 s) de la sesión de 4 personas con Socket.IO real (red local, sin Firebase).
 * La sesión completa de 10 minutos se ejecuta con: npm run prueba:sesion
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ejecutarSesion } from "../scripts/sesion-4-personas";

describe("Sesión de 4 personas con Socket.IO real", () => {
  it("prenden y apagan cámara, micrófono y pantalla sin desconectarse y todos ven lo mismo", { timeout: 30_000 }, async () => {
    const r = await ejecutarSesion({ duracionMs: 5_000, ritmoMs: 60 });
    assert.deepEqual(r.inconsistencias, []);
    assert.deepEqual(r.erroresAck, []);
    assert.equal(r.desconexiones, 0);
    assert.equal(r.peerLeft, 0);
    assert.ok(r.maxPresentando <= 1);
    assert.ok(r.acciones.media > 20 && r.acciones.pantalla > 5 && r.acciones.senales > 20, JSON.stringify(r.acciones));
    assert.equal(r.ok, true);
  });
});
