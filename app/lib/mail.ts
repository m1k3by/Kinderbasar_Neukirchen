import nodemailer, { type SendMailOptions } from 'nodemailer';
import { env } from './env';

const transporter = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: false,
  // STARTTLS erzwingen: sonst gehen Zugangsdaten und Mails mit Reset-Links im Klartext raus,
  // wenn der Server oder jemand dazwischen STARTTLS nicht anbietet.
  requireTLS: true,
  auth: {
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
  },
});

export const sendMail = async (to: string, subject: string, html: string) => {
  const mailOptions: SendMailOptions = {
    from: env.MAIL_FROM,
    to,
    subject,
    html,
  };

  await transporter.sendMail(mailOptions);
};