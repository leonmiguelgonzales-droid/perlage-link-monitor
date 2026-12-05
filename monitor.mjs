import { chromium } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const endpoint = process.env.WEB_APP_URL;
const secret = process.env.BRIDGE_SECRET;
const token = process.env.TELEGRAM_TOKEN;
const chatId = process.env.TELEGRAM_CHAT_ID;
const missing = ['WEB_APP_URL','BRIDGE_SECRET','TELEGRAM_TOKEN','TELEGRAM_CHAT_ID'].filter(k => !process.env[k]);
if (missing.length) throw Error('Missing repository secrets: ' + missing.join(', '));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const approved = url => /^https:\/\/(?:script\.google\.com|script\.googleusercontent\.com)\//i.test(url);
if (!approved(endpoint)) throw Error('WEB_APP_URL must be an HTTPS Google Apps Script URL.');

async function bridge(method, data) {
  const url = new URL(endpoint);
  if (method === 'GET') url.searchParams.set('key', secret);
  const response = await fetch(url, {
    method,
    headers: method === 'POST' ? { 'Content-Type': 'text/plain;charset=utf-8' } : {},
    body: method === 'POST' ? JSON.stringify({ key: secret, ...data }) : undefined,
    redirect: 'follow',
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw Error('Sheets bridge HTTP ' + response.status);
  const raw = await response.text();
  let result;
  try { result = JSON.parse(raw); } catch { throw Error('Sheets bridge did not return JSON. Check deployment access and URL.'); }
  if (!result.ok) throw Error('Sheets bridge: ' + (result.error || 'unknown error'));
  return result;
}

function summarize(text) {
  return text.replace(/\s+/g,' ').trim().slice(0, 350);
}
const errors = [
  ['not configured for link redirection', 'Short link domain not configured'],
  ['domain not found', 'Domain not found'],
  ["sorry, this page isn't available", 'Instagram page unavailable'],
  ['sorry, this page isn’t available', 'Instagram page unavailable'],
  ['sorry, this page is not available', 'Page unavailable'],
  ['the link you followed may be broken', 'Page or profile unavailable'],
  ['the page may have been removed', 'Page or profile unavailable']
];
const blocks = [
  'verify you are human',
  'checking your browser',
  'just a moment...',
  'unusual traffic',
  'too many requests',
  'please confirm you are a human',
  'access denied',
  'temporarily blocked',
  'please complete the security check'
];

async function inspect(browser, url, rowNumber) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'Asia/Manila',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  });
  const page = await context.newPage();
  let statusCode = null;
  let finalUrl = url;
  let screenshot = null;
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(3500);
    finalUrl = page.url();
    statusCode = response?.status() ?? null;
    const body = (await page.locator('body').innerText({ timeout: 10000 }).catch(() => '')).toLowerCase();
    const title = (await page.title().catch(() => '')).toLowerCase();
    const visible = body + '\n' + title;
    const isInstagram = /(^|\.)instagram\.com$/i.test(new URL(finalUrl).hostname);
    const isOnlyFans = /(^|\.)onlyfans\.com$/i.test(new URL(finalUrl).hostname);

    let status, details;
    const match = errors.find(([phrase]) => visible.includes(phrase));
    if (match) {
      status = 'Error'; details = match[1];
    } else if ([401,403,429].includes(statusCode) || blocks.some(phrase => visible.includes(phrase))) {
      status = 'Blocked'; details = 'Access restricted or automated browser challenged';
    } else if (statusCode >= 400) {
      status = 'Error'; details = 'HTTP ' + statusCode;
    } else if (!response) {
      status = 'Unverified'; details = 'No main page response';
    } else if (isInstagram || isOnlyFans) {
      // Never label these platforms Working simply because their HTML returned HTTP 200.
      // A logged-out/challenged page can be indistinguishable from a real account.
      status = 'Unverified';
      details = isInstagram ? 'Instagram profile not independently verified' : 'OnlyFans profile not independently verified';
    } else if (statusCode >= 200 && statusCode < 300 && body.trim().length >= 15) {
      status = 'Working'; details = 'Page rendered successfully';
    } else {
      status = 'Unverified'; details = 'Page content could not be verified';
    }
    if (status !== 'Working') {
      screenshot = join('screenshots', 'row-' + rowNumber + '.png');
      await page.screenshot({ path: screenshot, fullPage: false, timeout: 10000 }).catch(() => { screenshot = null; });
    }
    return { status, details, code: statusCode, finalUrl, screenshot };
  } catch (error) {
    finalUrl = page.url() || url;
    screenshot = join('screenshots', 'row-' + rowNumber + '.png');
    await page.screenshot({ path: screenshot, timeout: 5000 }).catch(() => { screenshot = null; });
    return { status: 'Unverified', details: 'Browser issue: ' + summarize(String(error.message)), code: statusCode, finalUrl, screenshot };
  } finally {
    await context.close();
  }
}

async function sendTelegram(text, screenshot) {
  if (screenshot) {
    try {
      const imageBytes = await readFile(screenshot);
      const data = new FormData();
      data.append('chat_id', chatId);
      data.append('caption', text.slice(0, 1024));
      data.append('photo', new Blob([imageBytes], {type:'image/png'}), 'error.png');
      const r = await fetch('https://api.telegram.org/bot' + token + '/sendPhoto', {
        method: 'POST', body: data, signal: AbortSignal.timeout(30000)
      });
      if (r.ok) return;
    } catch (error) { console.warn('Screenshot notification failed:', error.message); }
  }
  const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) throw Error('Telegram HTTP ' + r.status + ': ' + (await r.text()).slice(0,250));
}

await mkdir('screenshots', { recursive: true });
const { links } = await bridge('GET');
if (!Array.isArray(links)) throw Error('Sheet response missing links array');
console.log('Checking', links.length, 'links.');
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const entry of links) {
    const { row, name, url, previousStatus, notifications } = entry;
    if (!Number.isInteger(row) || row < 2 || !/^https?:\/\//i.test(url)) {
      console.log('Skipped invalid entry:', name);
      continue;
    }
    console.log('Checking:', name);
    let result = await inspect(browser, url, row);
    if (result.status === 'Error') {
      await sleep(3000);
      const second = await inspect(browser, url, row);
      // Avoid false alarms when repeated checks disagree.
      result = second.status === 'Error' ? second : { ...second, status: 'Unverified', details: 'Inconsistent results across retries' };
    }
    const now = new Date().toISOString();
    const record = { row, name, url, previousStatus, notifications, ...result, checkedAt: now };
    results.push(record);
    console.log(name, result.status, result.details);
  }
} finally {
  await browser.close();
}
await writeFile('results.json', JSON.stringify(results, null, 2));

const saved = await bridge('POST', { results: results.map(({ screenshot, ...r }) => r) });
console.log('Saved', saved.updated, 'rows.');

for (const result of results) {
  const previous = String(result.previousStatus || '').trim();
  const current = result.status;
  const disabled = ['no','off','false','disabled'].includes(String(result.notifications).toLowerCase().trim());
  if (disabled) continue;
  // Show Instagram browser challenges with a screenshot on every check.
  // A blocked check does NOT mean the Instagram account is unavailable.
  const isInstagram = /^https?:\/\/(?:www\.)?instagram\.com\//i.test(result.url);
  const instagramBlocked = isInstagram && current === 'Blocked';
  if (instagramBlocked) {
    const message = [
      '🟠 INSTAGRAM CHECK BLOCKED', '',
      'Name: ' + result.name,
      'URL: ' + result.url,
      'Status: Blocked (profile availability unknown)',
      'Details: ' + result.details,
      'HTTP: ' + (result.code ?? 'Unknown'),
      'Checked: ' + new Date(result.checkedAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) + ' PHT'
    ].join('\n');
    await sendTelegram(message, result.screenshot);
    continue;
  }
  if (!['Working','Error'].includes(current) || previous === current) continue;
  // The first run is diagnostic, but alert for confirmed errors to catch pre-existing dead links.
  if (current === 'Working' && (!previous || previous === 'Pending')) continue;
  const header = current === 'Error' ? '🔴 LINK ERROR' : '🟢 LINK RECOVERED';
  const message = [header, '', 'Name: ' + result.name, 'URL: ' + result.url,
    'Status: ' + current, 'Details: ' + result.details,
    'HTTP: ' + (result.code ?? 'Unknown'), 'Checked: ' + new Date(result.checkedAt).toLocaleString('en-PH',{timeZone:'Asia/Manila'}) + ' PHT'
  ].join('\n');
  await sendTelegram(message, current === 'Error' ? result.screenshot : null);
}
