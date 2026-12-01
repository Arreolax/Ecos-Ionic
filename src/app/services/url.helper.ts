/**
 * Normaliza y sanea la IP y configuración del servidor guardada por el usuario.
 * Evita errores como "Failed to construct 'URL': Invalid URL" cuando el usuario
 * ingresa "http://...", puertos inválidos (> 65535 como 77777), barras inclinadas o espacios accidentales.
 */
export function normalizeServerBaseUrl(rawIp?: string | null, rawPort?: string | null): string {
  if (!rawIp || !rawIp.trim()) {
    return 'http://localhost/ecos-ionic';
  }

  let clean = rawIp.trim().replace(/\/+$/, '');

  // 1. Extraer si viene un puerto en la cadena de IP (ej: "192.168.11.212:77777" o ":80")
  let portToUse = rawPort ? String(rawPort).trim() : '';

  const portMatch = clean.match(/:(\d+)(?:\/|$)/);
  if (portMatch) {
    portToUse = portMatch[1];
    clean = clean.replace(`:${portMatch[1]}`, '');
  }

  // 2. Validar que el puerto sea un número de puerto TCP válido (1 a 65535)
  // Nota: Puertos mayores a 65535 (como 77777) son inválidos en TCP y causan "Invalid URL"
  let validPort = '';
  if (portToUse) {
    const num = parseInt(portToUse, 10);
    if (!isNaN(num) && num > 0 && num <= 65535 && num !== 80 && num !== 443) {
      validPort = `:${num}`;
    }
  }

  // 3. Si no empieza con http:// o https://, anteponer http://
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }

  try {
    const parsed = new URL(clean);
    const protocol = parsed.protocol || 'http:';
    const hostname = parsed.hostname || 'localhost';

    // Manejo de la subcarpeta del backend (/ecos-ionic)
    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname || pathname === '/') {
      pathname = '/ecos-ionic';
    } else if (!pathname.endsWith('/ecos-ionic')) {
      pathname = `${pathname}/ecos-ionic`;
    }

    return `${protocol}//${hostname}${validPort}${pathname}`;
  } catch (e) {
    const withoutProtocol = clean
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .trim();
    return `http://${withoutProtocol}${validPort}/ecos-ionic`;
  }
}
