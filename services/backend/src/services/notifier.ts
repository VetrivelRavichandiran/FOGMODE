/** SNS notifier for passenger alerts. */
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import type { AlertRecord, NotificationPreferences } from '@fogmode/core';
import type { AppContext, Notifier } from '../context.js';
import type { JourneyRecord } from '../domain.js';

export function buildAlertMessage(alert: AlertRecord, journey: JourneyRecord, appBaseUrl: string | null): { subject: string; message: string } {
  const subject = `FOG MODE: ${alert.title}`.replace(/[^\x20-\x7E]/g, '').slice(0, 100);
  const lines = [
    alert.title,
    '',
    `WHAT HAPPENED: ${alert.what}`,
    `WHY IT MATTERS: ${alert.why}`,
    `WHAT TO DO: ${alert.action}`,
    '',
    `Journey: ${journey.firstTrainName} (${journey.firstTrainNumber}) -> ${journey.secondTrainName} (${journey.secondTrainNumber})`,
    `Interchange: ${journey.interchangeName} (${journey.interchangeCode})`,
    `Travel date: ${journey.travelDate}`,
    `Risk: ${alert.risk}${alert.successProbability != null ? ` (connection probability ${Math.round(alert.successProbability * 100)}%)` : ''}`,
    '',
    'VERIFIED INFORMATION:',
    ...(alert.verified.length ? alert.verified.map((v) => `- ${v}`) : ['- None']),
    '',
    'ESTIMATED INFORMATION:',
    ...(alert.estimated.length ? alert.estimated.map((v) => `- ${v}`) : ['- None']),
    '',
    appBaseUrl ? `Open FOG MODE: ${appBaseUrl}/journeys/${journey.id}` : 'Open FOG MODE to review this journey.',
    '',
    'FOG MODE never guarantees a connection. Check official station displays and railway staff for critical decisions.',
  ];
  return { subject, message: lines.join('\n') };
}

export function createSnsNotifier(topicArn: string, region: string, appBaseUrl: string | null): Notifier {
  const client = new SNSClient({ region });
  return {
    async publish({ alert, journey }: { alert: AlertRecord; journey: JourneyRecord; preferences: NotificationPreferences }) {
      try {
        const { subject, message } = buildAlertMessage(alert, journey, appBaseUrl);
        const res = await client.send(
          new PublishCommand({
            TopicArn: topicArn,
            Subject: subject,
            Message: message,
            MessageAttributes: {
              alertType: { DataType: 'String', StringValue: alert.type },
              severity: { DataType: 'String', StringValue: alert.severity },
              journeyId: { DataType: 'String', StringValue: journey.id },
              userId: { DataType: 'String', StringValue: alert.userId },
            },
          }),
        );
        return { status: 'PUBLISHED' as const, messageId: res.MessageId ?? null, error: null };
      } catch (err) {
        return { status: 'FAILED' as const, messageId: null, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

export function notifierFor(ctx: AppContext): Notifier | null {
  if (ctx.notifier) return ctx.notifier;
  if (ctx.config.alertsTopicArn) return createSnsNotifier(ctx.config.alertsTopicArn, ctx.config.awsRegion, ctx.config.appBaseUrl);
  return notifierForEmail(ctx);
}

/** Email transport abstraction so the notifier is testable without a real server. */
export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface MailTransport {
  send(message: MailMessage): Promise<{ messageId: string | null }>;
}

/** Resend HTTP API transport. */
export function createResendTransport(apiKey: string): MailTransport {
  return {
    async send(message) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Resend ${res.status}: ${body}`);
      }
      const json = (await res.json()) as { id?: string };
      return { messageId: json.id ?? null };
    },
  };
}

/** Minimal SMTP transport using Node built-ins (STARTTLS / SSL, AUTH LOGIN). */
export function createSmtpTransport(config: {
  host: string;
  port: number;
  user: string | null;
  password: string | null;
  startTls: boolean;
  ssl: boolean;
  timeoutSeconds: number;
}): MailTransport {
  return {
    async send(message) {
      const net = await import('node:net');
      const tls = await import('node:tls');
      const { host, port, user, password, startTls, ssl, timeoutSeconds } = config;
      const timeoutMs = timeoutSeconds * 1000;

      return new Promise((resolve, reject) => {
        let socket: any;
        let buffer = '';
        let state: 'greeting' | 'ehlo1' | 'starttls' | 'ehlo2' | 'auth' | 'authUser' | 'authPass' | 'mailFrom' | 'rcptTo' | 'data' | 'body' | 'quit' = 'greeting';
        let upgraded = false;
        const lines: string[] = [];
        let timer: NodeJS.Timeout | null = null;
        let finished = false;

        const finish = (err?: Error) => {
          if (finished) return;
          finished = true;
          if (timer) clearTimeout(timer);
          try { socket?.end(); } catch {}
          if (err) reject(err); else resolve({ messageId: `<${Date.now()}@${host}>` });
        };
        timer = setTimeout(() => finish(new Error('SMTP timeout')), timeoutMs);

        const write = (cmd: string) => socket.write(cmd + '\r\n');
        const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

        const handleLine = (line: string) => {
          lines.push(line);
          // multiline replies use '-' after code; final uses space
          if (/^\d{3}-/.test(line)) return; // wait for final
          const code = line.slice(0, 3);
          switch (state) {
            case 'greeting':
              if (code === '220') { state = 'ehlo1'; write(`EHLO ${host}`); }
              else finish(new Error(`SMTP greeting failed: ${line}`));
              break;
            case 'ehlo1':
              if (code === '250') {
                if (startTls && !ssl && !upgraded) { state = 'starttls'; write('STARTTLS'); }
                else if (user && password) { state = 'auth'; write('AUTH LOGIN'); }
                else { state = 'mailFrom'; write(`MAIL FROM:<${message.from}>`); }
              } else finish(new Error(`EHLO failed: ${line}`));
              break;
            case 'starttls':
              if (code === '220') {
                upgraded = true;
                const tlsSock = tls.connect({ socket, servername: host }, () => {
                  socket = tlsSock;
                  socket.on('data', onData);
                  state = 'ehlo2';
                  write(`EHLO ${host}`);
                });
                tlsSock.on('error', (e: Error) => finish(e));
              } else finish(new Error(`STARTTLS failed: ${line}`));
              break;
            case 'ehlo2':
              if (code === '250') {
                if (user && password) { state = 'auth'; write('AUTH LOGIN'); }
                else { state = 'mailFrom'; write(`MAIL FROM:<${message.from}>`); }
              } else finish(new Error(`EHLO2 failed: ${line}`));
              break;
            case 'auth':
              if (code === '334') { state = 'authUser'; write(b64(user!)); }
              else finish(new Error(`AUTH failed: ${line}`));
              break;
            case 'authUser':
              if (code === '334') { state = 'authPass'; write(b64(password!)); }
              else finish(new Error(`AUTH user failed: ${line}`));
              break;
            case 'authPass':
              if (code === '235') { state = 'mailFrom'; write(`MAIL FROM:<${message.from}>`); }
              else finish(new Error(`AUTH pass failed: ${line}`));
              break;
            case 'mailFrom':
              if (code === '250') { state = 'rcptTo'; write(`RCPT TO:<${message.to}>`); }
              else finish(new Error(`MAIL FROM failed: ${line}`));
              break;
            case 'rcptTo':
              if (code === '250' || code === '251') { state = 'data'; write('DATA'); }
              else finish(new Error(`RCPT TO failed: ${line}`));
              break;
            case 'data':
              if (code === '354') {
                state = 'body';
                const date = new Date().toUTCString();
                const body = [
                  `From: ${message.from}`,
                  `To: ${message.to}`,
                  `Subject: ${message.subject}`,
                  `Date: ${date}`,
                  'MIME-Version: 1.0',
                  'Content-Type: text/plain; charset=utf-8',
                  '',
                  message.text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'),
                  '.',
                ].join('\r\n');
                write(body);
              } else finish(new Error(`DATA failed: ${line}`));
              break;
            case 'body':
              if (code === '250') { state = 'quit'; write('QUIT'); }
              else finish(new Error(`Message rejected: ${line}`));
              break;
            case 'quit':
              finish();
              break;
            default:
              break;
          }
        };

        const onData = (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          let idx;
          while ((idx = buffer.indexOf('\r\n')) >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            if (line.length > 0) handleLine(line);
          }
        };

        if (ssl) {
          socket = tls.connect({ host, port, servername: host }, () => {});
        } else {
          socket = net.connect({ host, port });
        }
        socket.setEncoding('utf8');
        socket.on('data', onData);
        socket.on('error', (e: Error) => finish(e));
        socket.on('close', () => { if (state !== 'quit') finish(new Error('SMTP connection closed unexpectedly')); });
        socket.setTimeout(timeoutMs, () => finish(new Error('SMTP timeout')));
      });
    },
  };
}

/** Email notifier: resolves the recipient from the user store and sends via the transport. */
export function createEmailNotifier(options: {
  transport: MailTransport;
  from: string;
  appBaseUrl: string | null;
  resolveRecipient: (userId: string) => Promise<string | null>;
}): Notifier {
  return {
    async publish({ alert, journey }) {
      try {
        const to = await options.resolveRecipient(journey.userId);
        if (!to) return { status: 'FAILED', messageId: null, error: 'No recipient email for user' };
        const { subject, message } = buildAlertMessage(alert, journey, options.appBaseUrl);
        const res = await options.transport.send({ from: options.from, to, subject, text: message });
        return { status: 'PUBLISHED', messageId: res.messageId, error: null };
      } catch (err) {
        return { status: 'FAILED', messageId: null, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}



export function notifierForEmail(ctx: import("../context.js").AppContext): import("../context.js").Notifier | null {
  const cfg = ctx.config;
  if (cfg.resendApiKey) {
    const from = cfg.smtp.from || 'FOG MODE <alerts@resend.dev>';
    return createEmailNotifier({
      transport: createResendTransport(cfg.resendApiKey),
      from,
      appBaseUrl: cfg.appBaseUrl,
      resolveRecipient: async (userId) => {
        const u = await ctx.store.get(`USER#${userId}`, 'PROFILE');
        return (u && typeof u.email === 'string') ? u.email : null;
      },
    });
  }
  if (cfg.smtp.host && cfg.smtp.from) {
    return createEmailNotifier({
      transport: createSmtpTransport({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        user: cfg.smtp.user,
        password: cfg.smtp.password,
        startTls: cfg.smtp.startTls,
        ssl: cfg.smtp.ssl,
        timeoutSeconds: cfg.smtp.timeoutSeconds,
      }),
      from: cfg.smtp.fromName ? `${cfg.smtp.fromName} <${cfg.smtp.from}>` : cfg.smtp.from,
      appBaseUrl: cfg.appBaseUrl,
      resolveRecipient: async (userId) => {
        const u = await ctx.store.get(`USER#${userId}`, 'PROFILE');
        return (u && typeof u.email === 'string') ? u.email : null;
      },
    });
  }
  return null;
}
