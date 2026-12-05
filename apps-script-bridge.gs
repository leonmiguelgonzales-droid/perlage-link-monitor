// Add this file to the Google Apps Script project attached to Website Monitoring.
// Deploy it as a Web App: execute as Me, access Anyone.
// GitHub secret BRIDGE_SECRET must match Script Property BRIDGE_SECRET.
const MONITOR_SHEET_ID = '1U9qBH4Uv5bZp0hsvbFSMb5tjy6Ac-f-DmuYb5aalqi8';

function bridgeJson_(object) {
  return ContentService.createTextOutput(JSON.stringify(object))
    .setMimeType(ContentService.MimeType.JSON);
}

function bridgeAuthorized_(key) {
  const expected = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET');
  if (!expected || !key || String(key) !== expected) {
    throw new Error('Unauthorized');
  }
}

function doGet(e) {
  try {
    bridgeAuthorized_(e && e.parameter && e.parameter.key);
    const book = SpreadsheetApp.openById(MONITOR_SHEET_ID);
    const sheet = book.getSheetByName('Links');
    const count = sheet.getLastRow();
    if (count < 2) return bridgeJson_({ ok: true, links: [] });

    const rows = sheet.getRange(2, 1, count - 1, 8).getValues();
    const links = rows.map((r, i) => ({
      row: i + 2,
      name: String(r[0] || 'Row ' + (i + 2)),
      url: String(r[1] || '').trim(),
      previousStatus: String(r[2] || ''),
      notifications: String(r[7] || '')
    })).filter(item => /^https?:\/\//i.test(item.url));

    return bridgeJson_({ ok: true, links });
  } catch (error) {
    return bridgeJson_({ ok: false, error: String(error.message) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    if (!e || !e.postData) throw new Error('Missing request body');
    const payload = JSON.parse(e.postData.contents);
    bridgeAuthorized_(payload.key);
    if (!Array.isArray(payload.results)) throw new Error('Missing results');
    if (!lock.tryLock(20000)) throw new Error('Could not acquire sheet lock');

    const book = SpreadsheetApp.openById(MONITOR_SHEET_ID);
    const sheet = book.getSheetByName('Links');
    const history = book.getSheetByName('History');
    const allowed = ['Working', 'Error', 'Blocked', 'Unverified'];
    const colors = {
      Working:'#d9ead3', Error:'#f4cccc',
      Blocked:'#fce5cd', Unverified:'#fff2cc'
    };
    let updated = 0;

    payload.results.forEach(item => {
      const row = Number(item.row);
      if (!Number.isInteger(row) || row < 2 || row > sheet.getLastRow()) return;
      if (!allowed.includes(item.status)) return;

      const stored = sheet.getRange(row, 1, 1, 8).getValues()[0];
      // Do not write results onto a row that has been reordered or replaced meanwhile.
      if (String(stored[1]).trim() !== String(item.url).trim()) return;

      const previous = String(stored[2] || '');
      const time = new Date(item.checkedAt);
      const checked = isNaN(time.getTime()) ? new Date() : time;
      const detail = String(item.details || '').slice(0, 500);
      const lastWorking = item.status === 'Working' ? checked : stored[5];
      sheet.getRange(row, 3, 1, 5).setValues([[
        item.status, detail, checked, lastWorking,
        item.code === null || item.code === undefined ? '' : Number(item.code)
      ]]);
      sheet.getRange(row, 3).setBackground(colors[item.status]);
      if (previous !== item.status) {
        history.appendRow([checked, stored[0], stored[1], previous || 'Pending', item.status, detail]);
      }
      updated++;
    });
    return bridgeJson_({ ok: true, updated });
  } catch (error) {
    return bridgeJson_({ ok: false, error: String(error.message) });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}
