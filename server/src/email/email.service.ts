import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { FirebaseService } from '../firebase/firebase.service';
import {
  defaultBridesNotification,
  defaultBuyerConfirmation,
  defaultBuyerPending,
  defaultBuyerRejected,
  defaultBuyerThankYou,
} from './email.templates';

export interface PurchaseGiftLine {
  id?: string;
  nome?: string;
  descricao?: string;
  preco?: number;
  quantidade?: number;
  imagem?: string;
}

export interface PurchaseForEmail {
  id?: string;
  fromName?: string;
  email?: string;
  message?: string;
  gifts?: PurchaseGiftLine[];
  totalPrice?: number;
  paymentId?: string | null;
}

type TemplateKind =
  | 'buyerPending'
  | 'buyerConfirmation'
  | 'bridesNotification'
  | 'buyerRejected'
  | 'buyerThankYou';

interface ConfigDoc {
  bridesEmails?: string;
  emailTemplateBuyerPending?: string;
  emailTemplateBuyerConfirmation?: string;
  emailTemplateBridesNotification?: string;
  emailTemplateBuyerRejected?: string;
  emailTemplateBuyerThankYou?: string;
  emailSubjectBuyerPending?: string;
  emailSubjectBuyerConfirmation?: string;
  emailSubjectBridesNotification?: string;
  emailSubjectBuyerRejected?: string;
  emailSubjectBuyerThankYou?: string;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly firebaseService: FirebaseService) {}

  async sendBuyerPending(purchase: PurchaseForEmail): Promise<boolean> {
    if (!purchase?.email) {
      this.logger.warn(
        `[email] No buyer email on purchase ${purchase?.id ?? '(unknown)'}, skipping buyer pending.`,
      );
      return false;
    }
    return this.send(
      'buyerPending',
      purchase,
      purchase.email,
      'Pedido efetuado - aguardando pagamento — Mari & João',
    );
  }

  async sendBuyerConfirmation(purchase: PurchaseForEmail): Promise<boolean> {
    if (!purchase?.email) {
      this.logger.warn(
        `[email] No buyer email on purchase ${purchase?.id ?? '(unknown)'}, skipping buyer confirmation.`,
      );
      return false;
    }
    return this.send(
      'buyerConfirmation',
      purchase,
      purchase.email,
      'Pagamento confirmado — Mari & João',
    );
  }

  async sendBuyerRejected(purchase: PurchaseForEmail): Promise<boolean> {
    if (!purchase?.email) {
      this.logger.warn(
        `[email] No buyer email on purchase ${purchase?.id ?? '(unknown)'}, skipping buyer rejected.`,
      );
      return false;
    }
    return this.send(
      'buyerRejected',
      purchase,
      purchase.email,
      'Pagamento não aprovado — Mari & João',
    );
  }

  async sendBuyerThankYou(
    purchase: PurchaseForEmail,
    customMessage: string,
  ): Promise<boolean> {
    if (!purchase?.email) {
      this.logger.warn(
        `[email] No buyer email on purchase ${purchase?.id ?? '(unknown)'}, skipping buyer thank-you.`,
      );
      return false;
    }
    return this.send(
      'buyerThankYou',
      purchase,
      purchase.email,
      'Obrigado pelo seu presente! — Mari & João',
      undefined,
      customMessage,
    );
  }

  async sendBridesNotification(purchase: PurchaseForEmail): Promise<boolean> {
    try {
      const config = await this.loadConfig();
      const raw = (config.bridesEmails || '').trim();
      const recipients = raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (recipients.length === 0) {
        this.logger.warn(
          '[email] No bridesEmails configured, skipping brides notification.',
        );
        return false;
      }
      return this.send(
        'bridesNotification',
        purchase,
        recipients.join(', '),
        'Novo presente recebido!',
        config,
      );
    } catch (error) {
      this.logger.error(
        `[email] Failed to send brides notification: ${this.errMsg(error)}`,
      );
      return false;
    }
  }

  private async send(
    kind: TemplateKind,
    purchase: PurchaseForEmail,
    to: string,
    defaultSubject: string,
    preloadedConfig?: ConfigDoc,
    customMessage?: string,
  ): Promise<boolean> {
    try {
      const transporter = this.getTransporter();
      if (!transporter) {
        return false;
      }

      const config = preloadedConfig ?? (await this.loadConfig());
      const template = this.resolveTemplate(kind, config);
      const subject = this.resolveSubject(kind, config, defaultSubject);

      const html = this.renderTemplate(template, purchase, customMessage);

      const fromUser = process.env.GMAIL_USER || '';
      await transporter.sendMail({
        from: `"Mari & João" <${fromUser}>`,
        to,
        subject,
        html,
      });

      this.logger.log(
        `[email] Sent ${kind} for purchase ${purchase.id ?? '(no id)'} to ${to}`,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `[email] Failed to send ${kind} for purchase ${purchase.id ?? '(no id)'}: ${this.errMsg(error)}`,
      );
      return false;
    }
  }

  private getTransporter(): nodemailer.Transporter | null {
    const user = process.env.GMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) {
      this.logger.error(
        '[email] GMAIL_USER or GMAIL_APP_PASSWORD missing; cannot send emails.',
      );
      return null;
    }
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
      });
    }
    return this.transporter;
  }

  private async loadConfig(): Promise<ConfigDoc> {
    try {
      const db = this.firebaseService.getFirestore();
      const doc = await db.collection('config').doc('config').get();
      if (!doc.exists) return {};
      return (doc.data() as ConfigDoc) || {};
    } catch (error) {
      this.logger.warn(
        `[email] Could not load config doc, falling back to defaults: ${this.errMsg(error)}`,
      );
      return {};
    }
  }

  private resolveTemplate(kind: TemplateKind, config: ConfigDoc): string {
    if (kind === 'buyerPending') {
      return config.emailTemplateBuyerPending?.trim() || defaultBuyerPending;
    }
    if (kind === 'buyerConfirmation') {
      return (
        config.emailTemplateBuyerConfirmation?.trim() ||
        defaultBuyerConfirmation
      );
    }
    if (kind === 'buyerRejected') {
      return config.emailTemplateBuyerRejected?.trim() || defaultBuyerRejected;
    }
    if (kind === 'buyerThankYou') {
      return config.emailTemplateBuyerThankYou?.trim() || defaultBuyerThankYou;
    }
    return (
      config.emailTemplateBridesNotification?.trim() ||
      defaultBridesNotification
    );
  }

  private resolveSubject(
    kind: TemplateKind,
    config: ConfigDoc,
    fallback: string,
  ): string {
    if (kind === 'buyerPending') {
      return config.emailSubjectBuyerPending?.trim() || fallback;
    }
    if (kind === 'buyerConfirmation') {
      return config.emailSubjectBuyerConfirmation?.trim() || fallback;
    }
    if (kind === 'buyerRejected') {
      return config.emailSubjectBuyerRejected?.trim() || fallback;
    }
    if (kind === 'buyerThankYou') {
      return config.emailSubjectBuyerThankYou?.trim() || fallback;
    }
    return config.emailSubjectBridesNotification?.trim() || fallback;
  }

  private renderTemplate(
    template: string,
    purchase: PurchaseForEmail,
    customMessage?: string,
  ): string {
    const giftsHtml = this.renderGiftsHtml(purchase.gifts || []);
    const totalPrice = this.formatBRL(Number(purchase.totalPrice) || 0);
    const replacements: Record<string, string> = {
      fromName: this.escapeHtml(purchase.fromName || ''),
      email: this.escapeHtml(purchase.email || ''),
      message: this.escapeHtml(purchase.message || ''),
      customMessage: this.escapeHtml(customMessage || ''),
      totalPrice,
      paymentId: this.escapeHtml(String(purchase.paymentId ?? '')),
      gifts: giftsHtml,
    };
    return template.replace(/\{\{(\w+)\}\}/g, (full, key: string) =>
      Object.prototype.hasOwnProperty.call(replacements, key)
        ? replacements[key]
        : full,
    );
  }

  private renderGiftsHtml(gifts: PurchaseGiftLine[]): string {
    if (!gifts.length) {
      return '<p style="margin:0;color:#8a7a72;font-size:14px;">Sem itens.</p>';
    }
    return gifts
      .map((g) => {
        const nome = this.escapeHtml(g.nome || '');
        const descricao = this.escapeHtml(g.descricao || '');
        const preco = this.formatBRL(Number(g.preco) || 0);
        const quantidade = Math.max(1, Number(g.quantidade) || 1);
        const imagem = (g.imagem || '').trim();
        const imageCell = imagem
          ? `<td width="84" style="vertical-align:top;padding:0 14px 0 0;"><img src="${this.escapeAttr(imagem)}" alt="" width="84" height="84" style="display:block;width:84px;height:84px;object-fit:cover;border-radius:8px;border:1px solid #ecddd4;" /></td>`
          : '';
        return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;background:#faf6f3;border-radius:10px;">
  <tr>
    <td style="padding:14px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          ${imageCell}
          <td style="vertical-align:top;">
            <div style="font-family:Georgia,'Times New Roman',serif;font-size:16px;color:#3a2f2a;margin-bottom:4px;">${nome}</div>
            <div style="font-size:13px;color:#8a7a72;line-height:1.5;margin-bottom:8px;">${descricao}</div>
            <div style="font-size:13px;color:#5a4a42;">Quantidade: <strong>${quantidade}</strong></div>
          </td>
          <td style="vertical-align:top;text-align:right;white-space:nowrap;padding-left:12px;">
            <div style="font-family:Georgia,serif;font-size:16px;color:#DCAE9D;font-weight:600;">${preco}</div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
      })
      .join('');
  }

  private formatBRL(value: number): string {
    const safe = Number.isFinite(value) ? value : 0;
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    }).format(safe);
  }

  private escapeHtml(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private escapeAttr(input: string): string {
    return this.escapeHtml(input);
  }

  private errMsg(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
