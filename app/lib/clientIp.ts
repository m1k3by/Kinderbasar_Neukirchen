/**
 * IP des Aufrufers als Schlüssel für Rate-Limits und Logzeilen.
 *
 * Nur der erste Eintrag von `x-forwarded-for` zählt: die ganze Kette als Schlüssel ließe den
 * Aufrufer mit einem selbst angehängten Eintrag je Anfrage einen neuen Schlüssel wählen.
 * Vertrauenswürdig ist der erste Eintrag nur, wo die Plattform den Header selbst setzt (Vercel);
 * hinter einem Proxy, der nur anhängt, bleibt er vom Aufrufer wählbar.
 */
export function getClientIp(request: Request): string {
  const firstForwarded = request.headers.get('x-forwarded-for')?.split(',')[0].trim();
  if (firstForwarded) {
    return firstForwarded;
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}
