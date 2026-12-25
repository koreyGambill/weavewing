/** Collects what would be sent. The real sender reads `sent` in the background. */
export class Mailer {
  sent = [];

  send({ to, subject, body }) {
    this.sent.push({ to, subject, body });
  }
}
