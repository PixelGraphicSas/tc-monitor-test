/**
 * TC Monitor — Avisos, recordatorios y recepción de recibos (Google Apps Script)
 *
 * ACTUALIZACIÓN (con la cuenta dueña del script):
 *  1. Reemplaza el contenido por este archivo y vuelve a poner TU secreto en TOKEN. Guarda.
 *  2. Ejecuta UNA VEZ la función  instalarRecordatorios  (pedirá permisos nuevos: acéptalos).
 *  3. Implementar → Administrar implementaciones → ✏ → Versión: "Nueva versión" → Implementar.
 *
 * Recordatorios: se configuran DENTRO DE LA APP (Configuración → Recordatorios automáticos).
 * Este script revisa cada 30 minutos si toca enviar alguno, y se detiene solo cuando el colaborador sube todo.
 */
const TOKEN = 'CAMBIAR_POR_UN_SECRETO_LARGO';
const DOMINIO_PERMITIDO = '@pixel-g.com';   // solo se envían correos a este dominio
const PROJECT_ID = 'tc-monitor-pixel';      // proyecto de Firebase
const ORGS_VALIDAS = ['pixel-tc-monitor', 'pixel-tc-monitor-test'];
const ZONA = 'America/Bogota';
// Agenda por defecto si la app aún no ha enviado la suya: lunes a viernes 9:00 y 12:00
const AGENDA_DEFECTO = { recordatorios: [
  { hora: '09:00', dias: [1, 2, 3, 4, 5], activo: true },
  { hora: '12:00', dias: [1, 2, 3, 4, 5], activo: true } ], festivos: [] };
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
    if (d.action === 'buzon') return salida(enviarBuzon(d));
    if (d.action === 'registrar') return salida(registrarPortal(d));
    if (d.action === 'agenda') return salida(guardarAgenda(d));
    if (d.action === 'recordar') {
      if (ORGS_VALIDAS.indexOf(String(d.org)) < 0) return salida({ ok: false, error: 'org' });
      return salida({ ok: true, enviados: enviarRecordatorios(d.org) });
    }
    return salida({ ok: false, error: 'accion desconocida' });
  } catch (err) {
    return salida({ ok: false, error: String(err) });
  }
}

function destinoValido(to) {
  return to.indexOf('@') > 0 && to.slice(-DOMINIO_PERMITIDO.length) === DOMINIO_PERMITIDO;
}

/* ---------- Buzón de sugerencias, felicitaciones y dudas (llega a lab@pixel-g.com) ---------- */
const BUZON_DESTINO = 'lab@pixel-g.com';
function enviarBuzon(d) {
  const msg = String(d.mensaje || '').trim().slice(0, 4000);
  if (msg.length < 5) return { ok: false, error: 'mensaje vacio' };
  const tipo = String(d.tipo || 'Sugerencia').slice(0, 30);
  const nombre = String(d.nombre || '').slice(0, 80), email = String(d.email || '').slice(0, 120);
  const esTest = String(d.org) !== 'pixel-tc-monitor';
  const sinTilde = function (t) { return String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, ''); };   // asunto y remitente solo ASCII: algunos clientes de correo los muestran mal
  const asunto = (esTest ? '[TEST] ' : '') + 'TC Monitor - ' + sinTilde(tipo) + ' de ' + sinTilde(nombre || email || 'un usuario');
  const text = tipo + ' enviada desde TC Monitor v' + String(d.version || '') + '\n\nDe: ' + nombre + ' <' + email + '>\n\n' + msg;
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p><b>' + esc(tipo) + '</b> enviada desde TC Monitor v' + esc(String(d.version || '')) + '</p>'
    + '<p>De: ' + esc(nombre) + ' &lt;' + esc(email) + '&gt;</p><div style="border-left:3px solid #3b82f6;padding:6px 14px;background:#f8fafc;white-space:pre-wrap">' + esc(msg) + '</div>'
    + '<p style="color:#888;font-size:12px">Puedes responder directamente a este correo.</p></div>';
  const opts = { htmlBody: html, name: 'Buzon TC Monitor' };
  if (email.indexOf('@') > 0) opts.replyTo = email;
  GmailApp.sendEmail(BUZON_DESTINO, asunto, text, opts);
  return { ok: true };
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

/* ---------- Recordatorios programados (agenda definida en la app) ---------- */
function guardarAgenda(d) {
  if (ORGS_VALIDAS.indexOf(String(d.org)) < 0) return { ok: false, error: 'org' };
  const recs = (Array.isArray(d.recordatorios) ? d.recordatorios : []).slice(0, 12).map(function (r) {
    return { hora: normHora(r.hora), dias: (Array.isArray(r.dias) ? r.dias : []).map(Number).filter(function (x) { return x >= 1 && x <= 7; }), activo: r.activo !== false };
  });
  const fest = (Array.isArray(d.festivos) ? d.festivos : []).map(String).filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); }).slice(0, 400);
  PropertiesService.getScriptProperties().setProperty('agenda_' + d.org, JSON.stringify({ recordatorios: recs, festivos: fest }));
  return { ok: true };
}

function normHora(h) {            // "HH:MM" -> "HH:00" o "HH:30"
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(h || ''));
  if (!m) return '09:00';
  return ('0' + Math.min(23, Number(m[1]))).slice(-2) + ':' + (Number(m[2]) < 30 ? '00' : '30');
}

function leerAgenda(org) {
  const raw = PropertiesService.getScriptProperties().getProperty('agenda_' + org);
  return raw ? JSON.parse(raw) : AGENDA_DEFECTO;
}

// Se ejecuta cada 30 minutos: envía los recordatorios cuya hora y día coinciden
function recordatoriosProgramados() {
  const ahora = new Date();
  const diaSemana = Number(Utilities.formatDate(ahora, ZONA, 'u'));     // 1 = lunes … 7 = domingo
  const hoy = Utilities.formatDate(ahora, ZONA, 'yyyy-MM-dd');
  const hh = Utilities.formatDate(ahora, ZONA, 'HH');
  const mm = Number(Utilities.formatDate(ahora, ZONA, 'mm'));
  const franja = hh + ':' + (mm < 30 ? '00' : '30');
  const props = PropertiesService.getScriptProperties();
  ORGS_VALIDAS.forEach(function (org) {
    const ag = leerAgenda(org);
    if ((ag.festivos || []).indexOf(hoy) >= 0) return;
    const toca = (ag.recordatorios || []).some(function (r) {
      return r.activo !== false && normHora(r.hora) === franja && (r.dias || []).indexOf(diaSemana) >= 0;
    });
    if (!toca) return;
    const clave = 'ult_' + org + '_' + franja;
    if (props.getProperty(clave) === hoy) return;                        // ya se envió en esta franja hoy
    props.setProperty(clave, hoy);
    enviarRecordatorios(org);
  });
}

// Envía ya un recordatorio a quien tenga recibos pendientes (solo los portales de esa org)
function enviarRecordatorios(orgFiltro) {
  const todas = PropertiesService.getScriptProperties().getProperties();
  let enviados = 0;
  Object.keys(todas).forEach(function (k) {
    if (k.indexOf('p_') !== 0) return;
    try {
      const reg = JSON.parse(todas[k]);
      if (orgFiltro && reg.org !== orgFiltro) return;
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

// Se ejecuta a mano UNA VEZ: crea el disparador que revisa la agenda cada 30 minutos
function instalarRecordatorios() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'recordatoriosProgramados') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('recordatoriosProgramados').timeBased().everyMinutes(30).create();
}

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
  const tokenOAuth = ScriptApp.getOAuthToken();
  JSON.parse(raw).forEach(function (mail) {
    try {
      // Permiso de lectura SIN correo de "elemento compartido" (sendNotificationEmail=false)
      const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + file.getId()
        + '/permissions?sendNotificationEmail=false&supportsAllDrives=true', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + tokenOAuth },
        payload: JSON.stringify({ type: 'user', role: 'reader', emailAddress: mail })
      });
      if (r.getResponseCode() >= 300) console.warn('No se pudo compartir con', mail, r.getContentText().slice(0, 200));
    } catch (e) { console.warn('No se pudo compartir con', mail, String(e)); }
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
