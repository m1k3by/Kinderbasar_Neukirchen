import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock nodemailer before importing mail
const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'test-id' });
vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn().mockReturnValue({
      sendMail: sendMailMock,
    }),
  },
}));

// Import after mocking
const { sendMail } = await import('@/app/lib/mail');

describe('sendMail', () => {
  beforeEach(() => {
    sendMailMock.mockClear();
  });

  // Ohne requireTLS schickt nodemailer bei einem Server ohne STARTTLS Zugangsdaten und Mails
  // (Reset-Links, Temp-Passwörter) im Klartext.
  it('verlangt TLS für die SMTP-Verbindung', async () => {
    const nodemailer = (await import('nodemailer')).default;
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({ requireTLS: true }));
  });

  it('calls transporter.sendMail with correct from/to/subject/html', async () => {
    await sendMail('recipient@test.com', 'Test Subject', '<p>hello</p>');
    expect(sendMailMock).toHaveBeenCalledOnce();
    const opts = sendMailMock.mock.calls[0][0];
    expect(opts.to).toBe('recipient@test.com');
    expect(opts.subject).toBe('Test Subject');
    expect(opts.html).toBe('<p>hello</p>');
  });

  it('propagates errors from transporter.sendMail', async () => {
    sendMailMock.mockRejectedValueOnce(new Error('SMTP failure'));
    await expect(sendMail('a@b.com', 's', 'html')).rejects.toThrow('SMTP failure');
  });
});
