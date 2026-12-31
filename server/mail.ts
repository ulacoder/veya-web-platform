/** Where letters would go out. Each function says whether the letter was sent: if not, the administrator gets the link and hands it over. */
export interface Mailer {
  invite(email: string, token: string): Promise<boolean>;
  passwordReset(email: string, token: string): Promise<boolean>;
}

export const noMail: Mailer = { invite: async () => false, passwordReset: async () => false };
