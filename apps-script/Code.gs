/**
 * TC Monitor — Envío de avisos de recibos (Google Apps Script)
 *
 * INSTALACIÓN (hacerla con la cuenta contabilidad@pixel-g.com, así los correos salen de ahí):
 *  1. script.google.com → Nuevo proyecto → pega este archivo → guarda.
 *  2. Cambia TOKEN por un secreto largo (el mismo que pondrás en la app).
 *  3. Implementar → Nueva implementación → tipo "Aplicación web".
 *       Ejecutar como: Yo   |   Quién tiene acceso: Cualquier usuario
 *  4. Autoriza los permisos de Gmail cuando te los pida.
 *  5. Copia la URL que termina en /exec y pégala en la app (Configuración).
 */
const TOKEN = 'CAMBIAR_POR_UN_SECRETO_LARGO';
const DOMINIO_PERMITIDO = '@pixel-g.com';   // solo se envía a correos de este dominio
const MAX_ASUNTO = 200;

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.token !== TOKEN) return salida({ ok: false, error: 'token' });

    if (d.action === 'notify') {
      const to = String(d.to || '').trim().toLowerCase();
      if (to.indexOf('@') < 1 || to.slice(-DOMINIO_PERMITIDO.length) !== DOMINIO_PERMITIDO) {
        return salida({ ok: false, error: 'destinatario no permitido' });
      }
      GmailApp.sendEmail(to, String(d.subject || '').slice(0, MAX_ASUNTO), String(d.text || ''), {
        htmlBody: String(d.html || ''),
        name: 'Contabilidad Pixel Graphic'
      });
      return salida({ ok: true });
    }
    return salida({ ok: false, error: 'accion desconocida' });
  } catch (err) {
    return salida({ ok: false, error: String(err) });
  }
}

function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
