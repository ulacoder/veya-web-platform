// Letters. Each function says whether the letter was handed to the mail server: if not, the administrator gets the link
// and passes it on. A letter holds no patient's data.
import { createTransport } from "nodemailer";
import { z } from "zod";

export const language = z.enum(["ru", "kk", "en"]).default("ru");
export type Language = z.infer<typeof language>;

export interface Mailer {
  on: boolean;
  invite(email: string, token: string, clinic: string, language: Language): Promise<boolean>;
  passwordReset(email: string, token: string, hours: number, language: Language): Promise<boolean>;
  send(email: string, subject: string, text: string): Promise<boolean>;
}

export const noMail: Mailer = { on: false, invite: async () => false, passwordReset: async () => false, send: async () => false };

type Words = { invite: [subject: string, text: string]; reset: [subject: string, text: string] };
const WORDS: Record<Language, Words> = {
  ru: {
    invite: ["Приглашение в Veya", "{clinic} приглашает вас в Veya, сервис скрининга глазного дна.\n\nОткройте ссылку и придумайте пароль:\n{link}\n\nОна сработает один раз, в течение 7 дней. Если вы не ждали приглашения, ничего делать не нужно."],
    reset: ["Новый пароль Veya", "Откройте ссылку и задайте новый пароль:\n{link}\n\nОна сработает один раз. Срок в часах: {hours}. Если вы не просили новый пароль, ничего делать не нужно: старый продолжает работать."],
  },
  kk: {
    invite: ["Veya шақыруы", "{clinic} сізді көз түбін скринингтеу сервисі Veya-ға шақырады.\n\nСілтемені ашып, құпиясөз ойлап табыңыз:\n{link}\n\nСілтеме бір рет, 7 күн ішінде жұмыс істейді. Шақыруды күтпеген болсаңыз, ештеңе істеудің қажеті жоқ."],
    reset: ["Veya жаңа құпиясөзі", "Сілтемені ашып, жаңа құпиясөз қойыңыз:\n{link}\n\nСілтеме бір рет жұмыс істейді. Мерзімі, сағат: {hours}. Жаңа құпиясөз сұрамаған болсаңыз, ештеңе істеудің қажеті жоқ: ескісі жұмыс істей береді."],
  },
  en: {
    invite: ["Invitation to Veya", "{clinic} invites you to Veya, a service for retinal screening.\n\nOpen the link and choose a password:\n{link}\n\nIt works once, for 7 days. If you did not expect this invitation, there is nothing to do."],
    reset: ["A new Veya password", "Open the link and choose a new password:\n{link}\n\nIt works once. Valid for, hours: {hours}. If you did not ask for a new password, there is nothing to do: the old one still works."],
  },
};
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_all, key: string) => values[key]);

/** "url": smtps://user:password@mail.example.kz. "site": the address that people open. */
export function smtpMailer({ url, from, site }: { url: string; from: string; site: string }): Mailer {
  const transport = createTransport(url, { from });
  const send = async (to: string, subject: string, text: string) => {
    try {
      await transport.sendMail({ to, subject, text });
      return true;
    } catch (error) {
      console.error(JSON.stringify({ event: "mail_failed", message: (error as Error).message.replace(/\S+@\S+/g, "…") })); // no addresses in the log
      return false;
    }
  };
  return {
    on: true,
    send,
    invite: (email, token, clinic, to) => send(email, WORDS[to].invite[0], fill(WORDS[to].invite[1], { clinic, link: `${site}/invite#${token}` })),
    passwordReset: (email, token, hours, to) => send(email, WORDS[to].reset[0], fill(WORDS[to].reset[1], { hours: String(hours), link: `${site}/reset#${token}` })),
  };
}
