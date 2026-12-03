import type { IceServer } from "./eventos";

/** STUN y TURN tal como llegan de las variables de entorno (ver .env.example). */
export interface ConfigIce {
  stunUrls: string[];
  turnUrls: string[];
  turnUsername: string;
  turnCredential: string;
}

/**
 * TS-03 · Arma la lista `iceServers` que recibe el navegador en `rtc:config`.
 * Las credenciales del TURN salen solo de las variables de entorno: nunca están en el repositorio
 * ni en el código del frontend. Sin TURN_URLS se entrega solo STUN (suficiente en la misma red,
 * pero puede fallar entre redes distintas). Si hay TURN_URLS pero falta el usuario o la clave, el
 * TURN se omite: el navegador rechaza un TURN sin credenciales y con él fallaría todo el video.
 */
export function construirIceServers(config: ConfigIce): IceServer[] {
  const servidores: IceServer[] = [];
  if (config.stunUrls.length > 0) servidores.push({ urls: config.stunUrls });
  if (config.turnUrls.length > 0 && config.turnUsername && config.turnCredential) {
    servidores.push({
      urls: config.turnUrls,
      username: config.turnUsername,
      credential: config.turnCredential,
    });
  }
  return servidores;
}