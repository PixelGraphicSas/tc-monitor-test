/**
 * TC Monitor — Avisos, recordatorios y recepción de recibos (Google Apps Script)
 *
 * ACTUALIZACIÓN (con la cuenta dueña del script):
 *  1. Reemplaza el contenido por este archivo y vuelve a poner TU secreto en TOKEN. Guarda.
 *  2. Ejecuta UNA VEZ la función  instalarRecordatorios  (pedirá permisos nuevos: acéptalos).
 *  3. Implementar → Administrar implementaciones → ✏ → Versión: "Nueva versión" → Implementar.
 *
 * Recordatorios: lunes a viernes a las 9:00 y 12:00 (hora Colombia), hasta que el colaborador suba todo.
 */
const TOKEN = 'CAMBIAR_POR_UN_SECRETO_LARGO';
const DOMINIO_PERMITIDO = '@pixel-g.com';   // solo se envían correos a este dominio
const PROJECT_ID = 'tc-monitor-pixel';      // proyecto de Firebase
const ORGS_VALIDAS = ['pixel-tc-monitor', 'pixel-tc-monitor-test'];
const ZONA = 'America/Bogota';
const HORAS_RECORDATORIO = [9, 12];
// Festivos en los que NO se envían recordatorios (AAAA-MM-DD). Mantenla al día.
const FESTIVOS = ['2026-12-08', '2026-12-25', '2027-01-01', '2027-01-11'];
const MAX_BASE64 = 14 * 1024 * 1024;        // ~10 MB de archivo
const MIMES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);

    // Subida de recibos desde el portal: se autoriza con el enlace único del colaborador
    if (d.action === 'upload') return salida(subirRecibo(d));

    // Todo lo demás viene de la app: se autoriza con el TOKEN secreto
    if (d.token !== TOKEN) return salida({ ok: false, error: 'token' });

    if (d.action === 'notify') {
      const to = String(d.to || '').trim().toLowerCase();
      if (!destinoValido(to)) return salida({ ok: false, error: 'destinatario no permitido' });
      GmailApp.sendEmail(to, String(d.subject || '').slice(0, 200), String(d.text || ''), {
        htmlBody: String(d.html || ''), name: 'Contabilidad Pixel Graphic'
      });
      return salida({ ok: true });
    }
    if (d.action === 'registrar') return salida(registrarPortal(d));
    if (d.action === 'recordar') return salida({ ok: true, enviados: enviarRecordatorios(true) });
    return salida({ ok: false, error: 'accion desconocida' });
  } catch (err) {
    return salida({ ok: false, error: String(err) });
  }
}

function destinoValido(to) {
  return to.indexOf('@') > 0 && to.slice(-DOMINIO_PERMITIDO.length) === DOMINIO_PERMITIDO;
}

/* ---------- Registro de enlaces de portal y lectores de Drive (los envía la app) ---------- */
function registrarPortal(d) {
  const tk = String(d.portalToken || '');
  if (!/^[a-f0-9]{48}$/.test(tk) || ORGS_VALIDAS.indexOf(String(d.org)) < 0) return { ok: false, error: 'datos invalidos' };
  const props = PropertiesService.getScriptProperties();
  props.setProperty('p_' + tk, JSON.stringify({
    org: d.org, email: String(d.email || '').toLowerCase(), nombre: String(d.nombre || ''),
    base: String(d.base || ''), testTo: String(d.testTo || '').toLowerCase()
  }));
  if (Array.isArray(d.lectores) && d.lectores.length) {
    const lect = d.lectores.map(function (x) { return String(x).toLowerCase(); }).slice(0, 80);
    props.setProperty('lectores_' + d.org, JSON.stringify(lect));
  }
  return { ok: true };
}

/* ---------- Recordatorios programados ---------- */
function enviarRecordatorios(forzar) {
  const hoy = new Date();
  if (!forzar) {
    const diaSemana = Number(Utilities.formatDate(hoy, ZONA, 'u'));   // 1 = lunes … 7 = domingo
    if (diaSemana > 5) return 0;
    if (FESTIVOS.indexOf(Utilities.formatDate(hoy, ZONA, 'yyyy-MM-dd')) >= 0) return 0;
  }
  const todas = PropertiesService.getScriptProperties().getProperties();
  let enviados = 0;
  Object.keys(todas).forEach(function (k) {
    if (k.indexOf('p_') !== 0) return;
    try {
      const reg = JSON.parse(todas[k]);
      const tk = k.slice(2);
      const pend = pendientesDe(reg.org, tk);
      if (!pend.length) return;
      const para = reg.org === 'pixel-tc-monitor' ? reg.email : reg.testTo;   // en TEST solo al correo de pruebas
      if (!destinoValido(String(para || ''))) return;
      const enlace = reg.base ? reg.base + '?t=' + tk : '';
      const m = armarRecordatorio(reg.nombre || para.split('@')[0], pend, enlace);
      const asunto = (reg.org === 'pixel-tc-monitor' ? '' : '[TEST → ' + reg.email + '] ') + m.asunto;
      GmailApp.sendEmail(para, asunto, m.text, { htmlBody: m.html, name: 'Contabilidad Pixel Graphic' });
      enviados++;
    } catch (e) { console.error('Recordatorio fallido', k, e); }
  });
  return enviados;
}

// Recibos del enlace que aún no tienen archivo subido (lee el documento público del portal)
function pendientesDe(org, tk) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID
    + '/databases/(default)/documents/org/' + org + '/portal/' + tk;
  const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return [];
  const f = JSON.parse(r.getContentText()).fields || {};
  const subidos = (f.subidos && f.subidos.mapValue && f.subidos.mapValue.fields) || {};
  const vals = (f.items && f.items.arrayValue && f.items.arrayValue.values) || [];
  return vals.map(function (v) {
    const m = v.mapValue.fields;
    return { id: sv(m.id), fecha: sv(m.fecha), descripcion: sv(m.descripcion), moneda: sv(m.moneda), valor: nv(m.valor) };
  }).filter(function (i) { return !(i.id in subidos); });
}

function armarRecordatorio(nombre, items, enlace) {
  const txt = function (i) { return i.moneda === 'USD' ? 'US$' + i.valor.toFixed(2) : '$' + Math.round(i.valor).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
  const n = items.length;
  const asunto = 'Recordatorio: ' + n + ' recibo' + (n > 1 ? 's' : '') + ' pendiente' + (n > 1 ? 's' : '') + ' por subir — TC Pixel Graphic';
  const lineas = items.map(function (i) { return '• ' + i.fecha + ' — ' + i.descripcion + ' — ' + txt(i); });
  const text = 'Hola ' + nombre + ',\n\nTe faltan ' + n + ' recibo' + (n > 1 ? 's' : '') + ' por subir:\n\n' + lineas.join('\n')
    + (enlace ? '\n\nSúbelos aquí:\n' + enlace : '') + '\n\nGracias,\nContabilidad Pixel Graphic';
  const filas = items.map(function (i) {
    return '<tr><td style="padding:4px 10px;border-bottom:1px solid #eee">' + esc(i.fecha) + '</td><td style="padding:4px 10px;border-bottom:1px solid #eee">'
      + esc(i.descripcion) + '</td><td style="padding:4px 10px;border-bottom:1px solid #eee;text-align:right">' + esc(txt(i)) + '</td></tr>';
  }).join('');
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>Hola ' + esc(nombre) + ',</p>'
    + '<p>Te faltan <b>' + n + '</b> recibo' + (n > 1 ? 's' : '') + ' por subir:</p>'
    + '<table style="border-collapse:collapse;font-size:13px"><tr style="background:#f3f4f6"><th style="padding:4px 10px;text-align:left">Fecha</th><th style="padding:4px 10px;text-align:left">Descripción</th><th style="padding:4px 10px;text-align:right">Valor</th></tr>' + filas + '</table>'
    + (enlace ? '<p style="margin-top:18px"><a href="' + esc(enlace) + '" style="background:#3b82f6;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Subir mis recibos</a></p>' : '')
    + '<p>Gracias,<br>Contabilidad Pixel Graphic</p></div>';
  return { asunto: asunto, text: text, html: html };
}

// Se ejecuta a mano UNA VEZ: crea los disparadores diarios (9:00 y 12:00, hora Colombia)
function instalarRecordatorios() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'recordatoriosProgramados') ScriptApp.deleteTrigger(t);
  });
  HORAS_RECORDATORIO.forEach(function (h) {
    ScriptApp.newTrigger('recordatoriosProgramados').timeBased().everyDays(1).atHour(h).nearMinute(0).inTimezone(ZONA).create();
  });
}
function recordatoriosProgramados() { enviarRecordatorios(false); }

/* ---------- Subida de recibos desde el portal ---------- */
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
  const nombre = sv(f.nombre);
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
  compartirConLectores(file, org);
  return { ok: true, url: file.getUrl(), nombre: nombreArchivo };
}

// Da acceso de lectura a los usuarios del sistema (lista que mantiene la app)
function compartirConLectores(file, org) {
  const raw = PropertiesService.getScriptProperties().getProperty('lectores_' + org);
  if (!raw) return;
  JSON.parse(raw).forEach(function (mail) {
    try { file.addViewer(mail); } catch (e) { console.warn('No se pudo compartir con', mail, String(e)); }
  });
}

// Se ejecuta a mano si quieres dar acceso también a los archivos ya subidos
function compartirExistentes() {
  const orgs = { 'pixel-tc-monitor': 'Recibos TC Pixel', 'pixel-tc-monitor-test': 'Recibos TC Pixel (TEST)' };
  Object.keys(orgs).forEach(function (org) {
    const it = DriveApp.getRootFolder().getFoldersByName(orgs[org]);
    if (!it.hasNext()) return;
    (function recorrer(folder) {
      const files = folder.getFiles();
      while (files.hasNext()) compartirConLectores(files.next(), org);
      const subs = folder.getFolders();
      while (subs.hasNext()) recorrer(subs.next());
    })(it.next());
  });
}

/* ---------- Utilidades ---------- */
function sv(x) { return (x && x.stringValue) || ''; }
function nv(x) { return x ? Number(x.integerValue || x.doubleValue || 0) : 0; }
function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
function limpio(t) { return String(t).replace(/[^\wÁÉÍÓÚÑáéíóúñ .\-]/g, '_').slice(0, 80).trim(); }
function carpeta(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}
function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function autorizar() {
  UrlFetchApp.fetch('https://www.google.com');
  DriveApp.createFolder('_prueba_permisos').setTrashed(true);
  GmailApp.getInboxUnreadCount();
  ScriptApp.getProjectTriggers();
}
