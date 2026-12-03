import type { Ack } from "./eventos";

/** Mismas reglas del ID que backend-api: 8 caracteres, mayúsculas y números sin 0, O, 1, I, L. */
const ID_SALA_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

/** El ID de la sala sin espacios y en mayúsculas, o null si no cumple las reglas. */
export function normalizarId(valor: unknown): string | null {
  const id = typeof valor === "string" ? valor.trim().toUpperCase() : "";
  return ID_SALA_REGEX.test(id) ? id : null;
}

/** Si el cliente no mandó callback, se responde a la nada (sin romper el servidor). */
export function responderCon<T>(ack: unknown): Ack<T> {
  return typeof ack === "function" ? (ack as Ack<T>) : () => undefined;
}