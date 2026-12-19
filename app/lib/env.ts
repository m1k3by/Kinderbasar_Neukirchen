if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET Umgebungsvariable ist nicht gesetzt.');
}
if (!process.env.ADMIN_PASS) {
  throw new Error('ADMIN_PASS Umgebungsvariable ist nicht gesetzt.');
}

/** 32 Zeichen: ein HS256-Schlüssel braucht 256 Bit, ein kürzerer ist offline erratbar. */
export const MIN_JWT_SECRET_LENGTH = 32;

// Melden statt werfen: ob das Produktionsgeheimnis die Länge hat, ist nicht geprüft, und ein
// Wurf hier nähme beim Start die ganze Seite vom Netz.
if (process.env.JWT_SECRET.length < MIN_JWT_SECRET_LENGTH) {
  console.error('env error:', new Error(
    `JWT_SECRET ist kürzer als ${MIN_JWT_SECRET_LENGTH} Zeichen: neues Geheimnis setzen, danach melden sich alle neu an`
  ));
}

export const env = {
  ADMIN_USER: process.env.ADMIN_USER || 'admin',
  ADMIN_PASS: process.env.ADMIN_PASS,
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '587'),
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS,
  MAIL_FROM: process.env.MAIL_FROM,
  JWT_SECRET: process.env.JWT_SECRET,
} as const;