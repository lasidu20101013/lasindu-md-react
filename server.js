const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const REACT_API = 'https://homely-worthy-autotote--sadewrashmika06.replit.app';
const BOT_TOKEN = '9087443454:AAG_eo499GXdU1HDxUbQlmNCRlj5yGrRgM4';
const TELEGRAM_API = 'https://api.telegram.org/bot' + BOT_TOKEN;

// Load index.html once
const htmlFile = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

/* ===== WEB SERVER ===== */
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/react')) {
    const targetUrl = REACT_API + req.url;
    https.get(targetUrl, (proxyRes) => {
      let body = '';
      proxyRes.on('data', (chunk) => { body += chunk; });
      proxyRes.on('end', () => {
        res.writeHead(proxyRes.statusCode || 200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(body);
      });
    }).on('error', (err) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'Failed', error: err.message }));
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(htmlFile);
});

server.listen(PORT, () => {
  console.log('LASINDU MD REACT running on port ' + PORT);
});

/* ===== TELEGRAM BOT ===== */
function tgRequest(method, data) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(data);
    const opts = {
      hostname: 'api.telegram.org',
      path: '/bot' + BOT_TOKEN + '/' + method,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    };
    const req = https.request(opts, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch(e) { resolve({}); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function sendMsg(chatId, text, opts) {
  return tgRequest('sendMessage', { chat_id: chatId, text: text, parse_mode: 'HTML', ...opts });
}

function editMsg(chatId, msgId, text) {
  return tgRequest('editMessageText', { chat_id: chatId, message_id: msgId, text: text, parse_mode: 'HTML' });
}

// Fire reactions using the React API
let reactCounter = 0;
function fireReact(link, emoji) {
  reactCounter++;
  const url = REACT_API + '/api/react?link=' + encodeURIComponent(link) + '&emoji=' + encodeURIComponent(emoji) + '&_=' + Date.now() + '_' + reactCounter;
  return new Promise((resolve) => {
    const opts = {
      hostname: url.split('/')[2],
      path: url.replace(/^https?:\/\/[^/]+/, ''),
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': '*/*',
        'Referer': 'https://whatsapp.com/'
      }
    };
    const req = https.request(opts, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    });
    req.on('error', () => resolve('error'));
    req.end();
  });
}

// Active react jobs (chatId -> abort flag)
const activeJobs = {};

async function handleReact(chatId, args) {
  // Parse: /react <link> <emoji> <count>
  if (args.length < 3) {
    return sendMsg(chatId,
      '⚡ <b>Usage:</b>\n\n' +
      '<code>/react [link] [emoji] [count]</code>\n\n' +
      '📌 <b>Example:</b>\n' +
      '<code>/react https://whatsapp.com/channel/xxx/123 ❤️ 500</code>\n\n' +
      'You can use multiple emojis separated by spaces:\n' +
      '<code>/react https://whatsapp.com/channel/xxx/123 ❤️ 🔥 👍 1000</code>'
    );
  }

  const link = args[0];
  const count = parseInt(args[args.length - 1]);
  if (!link.includes('whatsapp.com/channel/')) {
    return sendMsg(chatId, '❌ Invalid WhatsApp channel link.');
  }
  if (isNaN(count) || count < 1) {
    return sendMsg(chatId, '❌ Invalid count. Use a number like 100, 500, 2500.');
  }
  if (count > 10000) {
    return sendMsg(chatId, '❌ Maximum 10,000 reactions per command.');
  }

  // Emojis = everything between link and count
  const emojis = args.slice(1, args.length - 1);
  if (emojis.length === 0) {
    return sendMsg(chatId, '❌ Provide at least one emoji.');
  }

  // Send initial status
  const statusMsg = await sendMsg(chatId,
    '🔥 <b>FIRE MODE</b>\n\n' +
    '📌 Link: <code>' + link + '</code>\n' +
    '😀 Emojis: ' + emojis.join(' ') + '\n' +
    '🔢 Count: ' + count + '\n\n' +
    '⏳ Starting...'
  );
  const msgId = statusMsg.result && statusMsg.result.message_id;

  // Set job as active
  activeJobs[chatId] = true;

  const batchSize = 100;
  let sent = 0;
  const startTime = Date.now();

  for (let i = 0; i < count; i += batchSize) {
    if (!activeJobs[chatId]) {
      if (msgId) editMsg(chatId, msgId,
        '🛑 <b>Stopped!</b>\n\n' +
        '✅ ' + sent + '/' + count + ' reactions fired\n' +
        '⏱ ' + ((Date.now() - startTime) / 1000).toFixed(1) + 's'
      );
      return;
    }

    const end = Math.min(i + batchSize, count);
    // Fire batch and wait for all to complete
    const promises = [];
    for (let j = i; j < end; j++) {
      const emoji = emojis[j % emojis.length];
      promises.push(fireReact(link, emoji));
    }
    await Promise.all(promises);
    sent = end;

    // Update status every 500 or at the end
    if (msgId && (sent % 500 === 0 || sent >= count)) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const rate = Math.round(sent / (elapsed / 60));
      editMsg(chatId, msgId,
        '🔥 <b>FIRE MODE</b>\n\n' +
        '📌 ' + emojis.join(' ') + ' → ' + count + '\n\n' +
        '✅ <b>' + sent + ' / ' + count + '</b> fired\n' +
        '⏱ ' + elapsed + 's | 🚀 ' + rate + '/min'
      );
    }
  }

  delete activeJobs[chatId];
  const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);

  if (msgId) editMsg(chatId, msgId,
    '🏁 <b>DONE!</b>\n\n' +
    '✅ ' + sent + ' reactions blasted!\n' +
    '😀 ' + emojis.join(' ') + '\n' +
    '⏱ ' + totalTime + 's\n' +
    '🚀 ' + Math.round(sent / (totalTime / 60)) + ' reacts/min'
  );
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (text === '/start') {
    return sendMsg(chatId,
      '⚡ <b>LASINDU MD REACT BOT</b>\n\n' +
      'WhatsApp Channel Reaction Tool 🔥\n\n' +
      '<b>Commands:</b>\n' +
      '/react - Send reactions to a post\n' +
      '/stop - Stop active reaction job\n\n' +
      '📌 <b>Usage:</b>\n' +
      '<code>/react [link] [emojis] [count]</code>\n\n' +
      '<b>Example:</b>\n' +
      '<code>/react https://whatsapp.com/channel/xxx/123 ❤️ 🔥 2500</code>\n\n' +
      '🌐 Website: lasindu-md-react-production.up.railway.app'
    );
  }

  if (text === '/stop') {
    if (activeJobs[chatId]) {
      activeJobs[chatId] = false;
      return sendMsg(chatId, '🛑 Stopping...');
    }
    return sendMsg(chatId, '❌ No active job to stop.');
  }

  if (text.startsWith('/react')) {
    const args = text.split(/\s+/).slice(1);
    return handleReact(chatId, args);
  }
}

// Long polling
let offset = 0;
async function poll() {
  try {
    const data = await tgRequest('getUpdates', { offset: offset, timeout: 30 });
    if (data.ok && data.result) {
      for (const update of data.result) {
        offset = update.update_id + 1;
        if (update.message) {
          handleMessage(update.message).catch(() => {});
        }
      }
    }
  } catch(e) {}
  setTimeout(poll, 500);
}

console.log('Telegram bot starting...');
poll();
