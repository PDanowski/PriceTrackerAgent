/**
 * Google Apps Script trigger for Smart Price Tracker Agent.
 *
 * Setup (one-time, easiest on a desktop browser):
 * 1. Open your Google Sheet -> Extensions -> Apps Script (or visit https://script.google.com).
 * 2. Paste this file into Code.gs and save.
 * 3. Open Project Settings -> Script Properties and add:
 *    - APP_URL       : Your deployed app URL (no trailing slash), e.g. https://ais-pre-....europe-west1.run.app
 *    - AGENT_SECRET  : Exact value of AGENT_TRIGGER_SECRET set in your app's Settings -> Secrets
 *    - SHEET_ID      : (Optional) Google Spreadsheet ID to update directly
 *    - ALERT_EMAIL   : (Optional) Email address for price-drop alerts via Gmail/MailApp
 * 4. Run installEvery3HoursTrigger() (or installDailyNoonTrigger()) once and approve Google permissions.
 * 5. (Optional for Android 1-tap run) Deploy -> New deployment -> Web app (Execute as: Me, Access: Only myself),
 *    then bookmark the Web App URL on your Android home screen.
 */

var BACKUP_FILE_NAME = 'Price_Tracker_Products_Backup.json';

function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  var appUrl = (props.getProperty('APP_URL') || '').replace(/\/+$/, '');
  var secret = props.getProperty('AGENT_SECRET') || '';
  if (!appUrl || !secret) {
    throw new Error('Missing Script Properties: APP_URL and AGENT_SECRET are required.');
  }
  return {
    appUrl: appUrl,
    secret: secret,
    sheetId: props.getProperty('SHEET_ID') || '',
    alertEmail: props.getProperty('ALERT_EMAIL') || '',
  };
}

function runPriceCheckNow(waitForResult) {
  var cfg = getConfig_();
  var wait = waitForResult !== false;
  var res = UrlFetchApp.fetch(cfg.appUrl + '/api/agent/trigger', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Agent-Secret': cfg.secret },
    payload: JSON.stringify({ wait: wait }),
    muteHttpExceptions: true,
  });

  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('Agent trigger failed (HTTP ' + code + '): ' + text);
  }

  var data = JSON.parse(text);
  if (!wait || !Array.isArray(data.products)) {
    Logger.log('Triggered background check: ' + text);
    return data;
  }

  if (data.products.length > 0) {
    saveDriveBackup_(data.products);
    if (cfg.sheetId) {
      updateGoogleSheet_(cfg.sheetId, data.products);
    }
  }

  if (cfg.alertEmail && Array.isArray(data.priceDrops) && data.priceDrops.length > 0) {
    sendDropEmail_(cfg.alertEmail, data.priceDrops);
  }

  Logger.log('Check complete: ' + data.products.length + ' products, ' + (data.priceDrops || []).length + ' drops.');
  return data;
}

function saveDriveBackup_(products) {
  var json = JSON.stringify(products, null, 2);
  var files = DriveApp.getFilesByName(BACKUP_FILE_NAME);
  if (files.hasNext()) {
    files.next().setContent(json);
  } else {
    DriveApp.createFile(BACKUP_FILE_NAME, json, MimeType.PLAIN_TEXT);
  }
}

function updateGoogleSheet_(sheetId, products) {
  var ss = SpreadsheetApp.openById(sheetId);
  var sheet = ss.getSheetByName('Price Log') || ss.getSheets()[0];
  var rows = [
    ['Product Title', 'Product URL', 'Current Price', 'Previous Price', 'Lowest Recorded', 'In Stock', 'Last Checked', 'Status'],
  ];

  products.forEach(function (p) {
    var curr = p.currency || 'zł';
    var fmt = function (v) {
      if (v === null || v === undefined || v === '') return 'N/A';
      var n = Number(v);
      return isNaN(n) ? 'N/A' : (curr === 'zł' || curr === 'PLN' ? n.toFixed(2) + ' zł' : curr + n.toFixed(2));
    };
    var status = 'Stabilna';
    if (p.previousPrice !== null && p.previousPrice !== undefined && p.currentPrice < p.previousPrice) {
      status = 'SPADEK (-' + (((p.previousPrice - p.currentPrice) / p.previousPrice) * 100).toFixed(1) + '%)';
    } else if (p.previousPrice !== null && p.previousPrice !== undefined && p.currentPrice > p.previousPrice) {
      status = 'WZROST (+' + (((p.currentPrice - p.previousPrice) / p.previousPrice) * 100).toFixed(1) + '%)';
    }
    rows.push([
      p.title || 'Bez nazwy',
      p.url || '',
      fmt(p.currentPrice),
      p.previousPrice !== null && p.previousPrice !== undefined ? fmt(p.previousPrice) : 'N/A',
      fmt(p.lowestPrice !== undefined ? p.lowestPrice : p.currentPrice),
      p.inStock !== false ? 'Dostępny' : 'Brak w magazynie',
      p.lastChecked || 'Never',
      status,
    ]);
  });

  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendDropEmail_(recipient, drops) {
  var itemsHtml = drops.map(function (d) {
    var title = escapeHtml_(d.title);
    var url = /^https?:\/\//i.test(String(d.url || '')) ? String(d.url) : '#';
    return '<li style="margin-bottom:8px;"><strong><a href="' + escapeHtml_(url) + '">' + title + '</a></strong>: ' +
      escapeHtml_(d.oldPrice) + ' → <strong>' + escapeHtml_(d.newPrice) + ' ' + escapeHtml_(d.currency) + '</strong></li>';
  }).join('');
  MailApp.sendEmail({
    to: recipient,
    subject: '[Price Alert] ' + drops.length + ' item(s) dropped in price!',
    htmlBody: '<h3>Price drops detected</h3><ul>' + itemsHtml + '</ul>',
  });
}

// Optional Web App handler for one-tap Android home screen shortcut (Deploy as Web App, Access: Only myself)
function doGet() {
  var result = runPriceCheckNow(false);
  return HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;padding:24px;"><h2>Price check started</h2>' +
    '<p>Products queued: ' + (result.productCount || 0) + '. You can close this tab now.</p></div>'
  );
}

function installEvery3HoursTrigger() {
  removePriceTrackerTriggers();
  ScriptApp.newTrigger('runPriceCheckNow').timeBased().everyHours(3).create();
}

function installDailyNoonTrigger() {
  removePriceTrackerTriggers();
  ScriptApp.newTrigger('runPriceCheckNow').timeBased().atHour(12).everyDays(1).create();
}

function removePriceTrackerTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runPriceCheckNow') {
      ScriptApp.deleteTrigger(t);
    }
  });
}
