/**
 * TC Monitor — Avisos y recepción de recibos (Google Apps Script)
 *
 * INSTALACIÓN / ACTUALIZACIÓN (con la cuenta contabilidad@pixel-g.com):
 *  1. script.google.com → tu proyecto → reemplaza el contenido por este archivo.
 *  2. Vuelve a poner TU secreto en TOKEN (el mismo de la app) y guarda.
 *  3. Implementar → Administrar implementaciones → ✏ (editar) → Versión: "Nueva versión" → Implementar.
 *     (La URL /exec se mantiene.) Autoriza los permisos nuevos (Drive y conexión externa).
 */
const TOKEN = 'CAMBIAR_POR_UN_SECRETO_LARGO';
const DOMINIO_PERMITIDO = '@pixel-g.com';   // solo se envían avisos a este dominio
const PROJECT_ID = 'tc-monitor-pixel';      // proyecto de Firebase
const ORGS_VALIDAS = ['pixel-tc-monitor', 'pixel-tc-monitor-test'];
const MAX_BASE64 = 14 * 1024 * 1024;        // ~10 MB de archivo
const MIMES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);

    // Subida de recibos desde el portal: se autoriza con el enlace único del colaborador
    if (d.action === 'upload') return salida(subirRecibo(d));

    // Avisos desde la app: se autoriza con el TOKEN secreto
    if (d.token !== TOKEN) return salida({ ok: false, error: 'token' });
    if (d.action === 'notify') {
      const to = String(d.to || '').trim().toLowerCase();
      if (to.indexOf('@') < 1 || to.slice(-DOMINIO_PERMITIDO.length) !== DOMINIO_PERMITIDO) {
        return salida({ ok: false, error: 'destinatario no permitido' });
      }
      GmailApp.sendEmail(to, String(d.subject || '').slice(0, 200), String(d.text || ''), {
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

function subirRecibo(d) {
  const org = String(d.org || '');
  const tk = String(d.portalToken || '');
  if (ORGS_VALIDAS.indexOf(org) < 0) return { ok: false, error: 'org' };
  if (!/^[a-f0-9]{48}$/.test(tk)) return { ok: false, error: 'enlace invalido' };

  // Verifica el enlace leyendo su documento en Firestore (la regla solo deja leer si se conoce el token)
  const url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID
    + '/databases/(default)/documents/org/' + org + '/portal/' + tk;
  const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return { ok: false, error: 'enlace no encontrado' };
  const f = JSON.parse(r.getContentText()).fields || {};
  const nombre = (f.nombre && f.nombre.stringValue) || '';
  const vals = (f.items && f.items.arrayValue && f.items.arrayValue.values) || [];
  const item = vals.map(function (v) {
    const m = v.mapValue.fields;
    return { id: sv(m.id), periodoKey: sv(m.periodoKey), fecha: sv(m.fecha), descripcion: sv(m.descripcion) };
  }).filter(function (i) { return i.id === d.itemId; })[0];
  if (!item) return { ok: false, error: 'recibo no corresponde a este enlace' };

  const mime = String(d.mime || '');
  const ext = MIMES[mime];
  if (!ext) return { ok: false, error: 'tipo de archivo no permitido (PDF, PNG, JPG o WEBP)' };
  const b64 = String(d.data || '');
  if (!b64 || b64.length > MAX_BASE64) return { ok: false, error: 'archivo vacio o mayor a 10 MB' };

  const raiz = carpeta(DriveApp.getRootFolder(), 'Recibos TC Pixel' + (org.slice(-5) === '-test' ? ' (TEST)' : ''));
  const porPeriodo = carpeta(raiz, limpio(item.periodoKey || 'sin-periodo'));
  const porPersona = carpeta(porPeriodo, limpio(nombre || 'sin-nombre'));
  const nombreArchivo = limpio(item.fecha.replace(/\//g, '-') + '_' + item.descripcion) + '_' + Date.now() + '.' + ext;
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, nombreArchivo);
  const file = porPersona.createFile(blob);
  return { ok: true, url: file.getUrl(), nombre: nombreArchivo };
}

function sv(x) { return (x && x.stringValue) || ''; }
function limpio(t) { return String(t).replace(/[^\wÁÉÍÓÚÑáéíóúñ .\-]/g, '_').slice(0, 80).trim(); }
function carpeta(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}
function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
