export const defaultBuyerPending = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Recebemos seu presente</title>
  </head>
  <body style="margin:0;padding:0;background:#faf6f3;font-family:Helvetica,Arial,sans-serif;color:#3a2f2a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6f3;padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:#DCAE9D;padding:40px 32px;text-align:center;">
                <h1 style="margin:0;font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:32px;font-weight:400;color:#ffffff;letter-spacing:1px;">Recebemos seu presente</h1>
                <p style="margin:12px 0 0;font-family:Georgia,serif;font-size:15px;color:#fff7f2;font-style:italic;">Mari & João</p>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 40px 16px;">
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá <strong>{{fromName}}</strong>,</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Recebemos sua escolha de presente e estamos só aguardando a confirmação do pagamento para concluir tudo. Assim que o pagamento for aprovado, te enviaremos um novo e-mail.</p>
                <p style="margin:0 0 8px;font-size:16px;line-height:1.6;">Sua mensagem:</p>
                <blockquote style="margin:0 0 24px;padding:14px 18px;background:#faf6f3;border-left:3px solid #DCAE9D;font-style:italic;color:#5a4a42;font-size:15px;line-height:1.5;">{{message}}</blockquote>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Resumo do pedido</h2>
                {{gifts}}
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:16px;color:#3a2f2a;padding:14px 0;border-top:2px solid #DCAE9D;">Total</td>
                    <td style="font-size:20px;color:#DCAE9D;font-weight:600;text-align:right;padding:14px 0;border-top:2px solid #DCAE9D;font-family:Georgia,serif;">{{totalPrice}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:8px;">Status</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:8px;">Aguardando pagamento</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:4px;">ID do pagamento</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:4px;">{{paymentId}}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="background:#faf6f3;padding:24px 40px;text-align:center;font-size:13px;color:#8a7a72;line-height:1.6;">
                Com carinho,<br/>
                <span style="font-family:'Playfair Display',Georgia,serif;font-size:16px;color:#DCAE9D;">Mari & João</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const defaultBuyerConfirmation = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Pagamento confirmado</title>
  </head>
  <body style="margin:0;padding:0;background:#faf6f3;font-family:Helvetica,Arial,sans-serif;color:#3a2f2a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6f3;padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:#DCAE9D;padding:40px 32px;text-align:center;">
                <h1 style="margin:0;font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:32px;font-weight:400;color:#ffffff;letter-spacing:1px;">Pagamento confirmado</h1>
                <p style="margin:12px 0 0;font-family:Georgia,serif;font-size:15px;color:#fff7f2;font-style:italic;">Muito obrigado!</p>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 40px 16px;">
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá <strong>{{fromName}}</strong>,</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Seu pagamento foi aprovado e seu presente está confirmado. Não temos palavras pra agradecer esse carinho — vocês acabam de fazer parte de uma das fases mais importantes da nossa vida.</p>
                <p style="margin:0 0 8px;font-size:16px;line-height:1.6;">Sua mensagem:</p>
                <blockquote style="margin:0 0 24px;padding:14px 18px;background:#faf6f3;border-left:3px solid #DCAE9D;font-style:italic;color:#5a4a42;font-size:15px;line-height:1.5;">{{message}}</blockquote>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Resumo do pedido</h2>
                {{gifts}}
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:16px;color:#3a2f2a;padding:14px 0;border-top:2px solid #DCAE9D;">Total pago</td>
                    <td style="font-size:20px;color:#DCAE9D;font-weight:600;text-align:right;padding:14px 0;border-top:2px solid #DCAE9D;font-family:Georgia,serif;">{{totalPrice}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:8px;">Status</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:8px;">Aprovado</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:4px;">ID do pagamento</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:4px;">{{paymentId}}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="background:#faf6f3;padding:24px 40px;text-align:center;font-size:13px;color:#8a7a72;line-height:1.6;">
                Te esperamos para celebrar com a gente.<br/>
                <span style="font-family:'Playfair Display',Georgia,serif;font-size:16px;color:#DCAE9D;">Mari & João</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const defaultBuyerRejected = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Pagamento não aprovado</title>
  </head>
  <body style="margin:0;padding:0;background:#faf6f3;font-family:Helvetica,Arial,sans-serif;color:#3a2f2a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6f3;padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:#DCAE9D;padding:40px 32px;text-align:center;">
                <h1 style="margin:0;font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:32px;font-weight:400;color:#ffffff;letter-spacing:1px;">Pagamento não aprovado</h1>
                <p style="margin:12px 0 0;font-family:Georgia,serif;font-size:15px;color:#fff7f2;font-style:italic;">Mari & João</p>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 40px 16px;">
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá <strong>{{fromName}}</strong>,</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Não foi possível processar seu pagamento. Por favor, tente novamente acessando o site e selecionando os presentes desejados.</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Se o problema persistir, entre em contato com a gente — ficaremos felizes em ajudar.</p>
                <p style="margin:0 0 8px;font-size:16px;line-height:1.6;">Sua mensagem:</p>
                <blockquote style="margin:0 0 24px;padding:14px 18px;background:#faf6f3;border-left:3px solid #DCAE9D;font-style:italic;color:#5a4a42;font-size:15px;line-height:1.5;">{{message}}</blockquote>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Tentativa de pedido</h2>
                {{gifts}}
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:16px;color:#3a2f2a;padding:14px 0;border-top:2px solid #DCAE9D;">Total</td>
                    <td style="font-size:20px;color:#DCAE9D;font-weight:600;text-align:right;padding:14px 0;border-top:2px solid #DCAE9D;font-family:Georgia,serif;">{{totalPrice}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:8px;">Status</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:8px;">Não aprovado</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:4px;">ID do pagamento</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:4px;">{{paymentId}}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="background:#faf6f3;padding:24px 40px;text-align:center;font-size:13px;color:#8a7a72;line-height:1.6;">
                Com carinho,<br/>
                <span style="font-family:'Playfair Display',Georgia,serif;font-size:16px;color:#DCAE9D;">Mari & João</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const defaultBuyerThankYou = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Obrigado pelo seu presente</title>
  </head>
  <body style="margin:0;padding:0;background:#faf6f3;font-family:Helvetica,Arial,sans-serif;color:#3a2f2a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6f3;padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:#DCAE9D;padding:40px 32px;text-align:center;">
                <h1 style="margin:0;font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:32px;font-weight:400;color:#ffffff;letter-spacing:1px;">Obrigado!</h1>
                <p style="margin:12px 0 0;font-family:Georgia,serif;font-size:15px;color:#fff7f2;font-style:italic;">Mari & João</p>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 40px 16px;">
                <p style="margin:0 0 8px;font-size:16px;line-height:1.6;font-weight:600;">Mensagem dos noivos:</p>
                <blockquote style="margin:0 0 20px;padding:14px 18px;background:#faf6f3;border-left:3px solid #DCAE9D;font-style:italic;color:#5a4a42;font-size:15px;line-height:1.5;white-space:pre-wrap;">{{customMessage}}</blockquote>
                <p style="margin:0 0 8px;font-size:16px;line-height:1.6;font-weight:600;">Você escreveu:</p>
                <blockquote style="margin:0 0 24px;padding:14px 18px;background:#faf6f3;border-left:3px solid #DCAE9D;font-style:italic;color:#5a4a42;font-size:15px;line-height:1.5;">{{message}}</blockquote>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Seu presente</h2>
                {{gifts}}
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:16px;color:#3a2f2a;padding:14px 0;border-top:2px solid #DCAE9D;">Total</td>
                    <td style="font-size:20px;color:#DCAE9D;font-weight:600;text-align:right;padding:14px 0;border-top:2px solid #DCAE9D;font-family:Georgia,serif;">{{totalPrice}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:8px;">Status</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:8px;">Respondido</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:4px;">ID do pagamento</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:4px;">{{paymentId}}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="background:#faf6f3;padding:24px 40px;text-align:center;font-size:13px;color:#8a7a72;line-height:1.6;">
                Com muito carinho,<br/>
                <span style="font-family:'Playfair Display',Georgia,serif;font-size:16px;color:#DCAE9D;">Mari & João</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const defaultBridesNotification = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Novo presente recebido</title>
  </head>
  <body style="margin:0;padding:0;background:#faf6f3;font-family:Helvetica,Arial,sans-serif;color:#3a2f2a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6f3;padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:#DCAE9D;padding:40px 32px;text-align:center;">
                <h1 style="margin:0;font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:32px;font-weight:400;color:#ffffff;letter-spacing:1px;">Alguém comprou um presente!</h1>
                <p style="margin:12px 0 0;font-family:Georgia,serif;font-size:15px;color:#fff7f2;font-style:italic;">Pagamento aprovado</p>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Quem mandou</h2>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">
                  <tr>
                    <td style="font-size:14px;color:#8a7a72;padding:6px 0;width:120px;">Nome</td>
                    <td style="font-size:15px;color:#3a2f2a;padding:6px 0;font-weight:600;">{{fromName}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:14px;color:#8a7a72;padding:6px 0;">E-mail</td>
                    <td style="font-size:15px;color:#3a2f2a;padding:6px 0;">{{email}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:14px;color:#8a7a72;padding:6px 0;vertical-align:top;">Mensagem</td>
                    <td style="font-size:15px;color:#3a2f2a;padding:6px 0;line-height:1.5;font-style:italic;">{{message}}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 8px;">
                <h2 style="margin:0 0 16px;font-family:'Playfair Display',Georgia,serif;font-size:20px;font-weight:400;color:#3a2f2a;border-bottom:1px solid #ecddd4;padding-bottom:10px;">Presentes</h2>
                {{gifts}}
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:16px;color:#3a2f2a;padding:14px 0;border-top:2px solid #DCAE9D;">Total</td>
                    <td style="font-size:20px;color:#DCAE9D;font-weight:600;text-align:right;padding:14px 0;border-top:2px solid #DCAE9D;font-family:Georgia,serif;">{{totalPrice}}</td>
                  </tr>
                  <tr>
                    <td style="font-size:13px;color:#8a7a72;padding-top:8px;">ID do pagamento</td>
                    <td style="font-size:13px;color:#8a7a72;text-align:right;padding-top:8px;">{{paymentId}}</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
