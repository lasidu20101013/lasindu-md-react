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

// Fire reactions via own proxy (same path the website uses)
let reactCounter = 0;
function fireReact(link, emoji) {
  reactCounter++;
  const reqPath = '/api/react?link=' + encodeURIComponent(link) + '&emoji=' + encodeURIComponent(emoji) + '&_=' + Date.now() + '_' + reactCounter;
  return new Promise((resolve) => {
    http.get('http://127.0.0.1:' + PORT + reqPath, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    }).on('error', () => resolve('error'));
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

/* ===== AUTO REACT ===== */
const autoJobs = {}; // chatId -> { active, channelId, emojis, count, postNum, interval }

function checkPostExists(postLink, emoji) {
  const reqPath = '/api/react?link=' + encodeURIComponent(postLink) + '&emoji=' + encodeURIComponent(emoji) + '&_check=' + Date.now();
  return new Promise((resolve) => {
    http.get('http://127.0.0.1:' + PORT + reqPath, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { const data = JSON.parse(body); resolve(data.status === 'Success'); }
        catch(e) { resolve(false); }
      });
    }).on('error', () => resolve(false));
  });
}

async function autoReactLoop(chatId) {
  const job = autoJobs[chatId];
  if (!job || !job.active) return;

  const baseLink = 'https://whatsapp.com/channel/' + job.channelId + '/';
  const testEmoji = job.emojis[0];

  // Status message
  const statusMsg = await sendMsg(chatId,
    '🔄 <b>AUTO REACT ACTIVE</b>\n\n' +
    '📌 Channel: <code>' + job.channelId + '</code>\n' +
    '😀 Emojis: ' + job.emojis.join(' ') + '\n' +
    '🔢 Per post: ' + job.count + '\n' +
    '⏳ Waiting for post #' + job.postNum + '...\n\n' +
    'Use /stopauto to stop'
  );
  const msgId = statusMsg.result && statusMsg.result.message_id;

  while (job.active) {
    const postLink = baseLink + job.postNum;
    const exists = await checkPostExists(postLink, testEmoji);

    if (exists) {
      // Post found! Blast reactions
      if (msgId) editMsg(chatId, msgId,
        '🔥 <b>POST #' + job.postNum + ' FOUND!</b>\n\n' +
        '⚡ Blasting ' + job.count + ' reactions...'
      );

      // Fire reactions
      const batchSize = 50;
      let sent = 0;
      for (let i = 0; i < job.count && job.active; i += batchSize) {
        const end = Math.min(i + batchSize, job.count);
        const promises = [];
        for (let j = i; j < end; j++) {
          const emoji = job.emojis[j % job.emojis.length];
          promises.push(fireReact(postLink, emoji));
        }
        await Promise.all(promises);
        sent = end;
      }

      sendMsg(chatId,
        '✅ <b>Post #' + job.postNum + '</b> — ' + sent + ' reactions blasted! ' + job.emojis.join(' ')
      );

      // Move to next post
      job.postNum++;

      // Update status for next post
      if (msgId) editMsg(chatId, msgId,
        '🔄 <b>AUTO REACT ACTIVE</b>\n\n' +
        '📌 Channel: <code>' + job.channelId + '</code>\n' +
        '😀 Emojis: ' + job.emojis.join(' ') + '\n' +
        '🔢 Per post: ' + job.count + '\n' +
        '⏳ Waiting for post #' + job.postNum + '...\n' +
        '🕐 Checking every ' + job.interval + 's\n\n' +
        'Use /stopauto to stop'
      );
    }

    // Wait before next check
    await new Promise(r => setTimeout(r, job.interval * 1000));
  }

  if (msgId) editMsg(chatId, msgId,
    '🛑 <b>AUTO REACT STOPPED</b>\n\n' +
    '📌 Last checked post: #' + job.postNum
  );
}

async function handleAutoReact(chatId, args) {
  // /auto <channel_link> <start_post> <emojis...> <count> [interval]
  if (args.length < 4) {
    return sendMsg(chatId,
      '🔄 <b>Auto React Usage:</b>\n\n' +
      '<code>/auto [channel_link] [start_post#] [emojis] [count]</code>\n\n' +
      '📌 <b>Example:</b>\n' +
      '<code>/auto https://whatsapp.com/channel/xxx 105 ❤️ 🔥 👍 2500</code>\n\n' +
      'This will watch from post 105 onwards.\n' +
      'When a new post appears, it blasts reactions automatically!\n\n' +
      'Optional: add check interval in seconds at the end:\n' +
      '<code>/auto https://whatsapp.com/channel/xxx 105 ❤️ 2500 10</code>\n' +
      '(checks every 10 seconds, default is 5)'
    );
  }

  const link = args[0];
  if (!link.includes('whatsapp.com/channel/')) {
    return sendMsg(chatId, '❌ Invalid WhatsApp channel link.');
  }

  // Extract channel ID from link
  const match = link.match(/channel\/([^/]+)/);
  if (!match) return sendMsg(chatId, '❌ Cannot extract channel ID.');
  const channelId = match[1];

  const startPost = parseInt(args[1]);
  if (isNaN(startPost)) return sendMsg(chatId, '❌ Invalid start post number.');

  const count = parseInt(args[args.length - 1]);
  const countOrInterval = parseInt(args[args.length - 2]);

  let emojis, interval = 5;
  if (!isNaN(count) && !isNaN(countOrInterval) && countOrInterval > 100) {
    // Last is interval, second-last is count
    emojis = args.slice(2, args.length - 2);
    interval = count;
    // swap
    const realCount = countOrInterval;
    autoJobs[chatId] = { active: true, channelId, emojis, count: realCount, postNum: startPost, interval };
  } else {
    emojis = args.slice(2, args.length - 1);
    autoJobs[chatId] = { active: true, channelId, emojis, count, postNum: startPost, interval };
  }

  if (emojis.length === 0) return sendMsg(chatId, '❌ Provide at least one emoji.');
  if (isNaN(autoJobs[chatId].count)) return sendMsg(chatId, '❌ Invalid count.');

  autoReactLoop(chatId);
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
      '/auto - Auto react to new posts\n' +
      '/stop - Stop react job\n' +
      '/stopauto - Stop auto react\n\n' +
      '📌 <b>React:</b>\n' +
      '<code>/react [link] [emojis] [count]</code>\n\n' +
      '📌 <b>Auto React:</b>\n' +
      '<code>/auto [channel_link] [start_post#] [emojis] [count]</code>\n\n' +
      '🌐 Website: lasindu-md-react-production.up.railway.app'
    );
  }

  if (text === '/stop') {
    if (activeJobs[chatId]) {
      activeJobs[chatId] = false;
      return sendMsg(chatId, '🛑 Stopping react...');
    }
    return sendMsg(chatId, '❌ No active react job.');
  }

  if (text === '/stopauto') {
    if (autoJobs[chatId] && autoJobs[chatId].active) {
      autoJobs[chatId].active = false;
      return sendMsg(chatId, '🛑 Stopping auto react...');
    }
    return sendMsg(chatId, '❌ No active auto react job.');
  }

  if (text.startsWith('/react')) {
    const args = text.split(/\s+/).slice(1);
    return handleReact(chatId, args);
  }

  if (text.startsWith('/auto')) {
    const args = text.split(/\s+/).slice(1);
    return handleAutoReact(chatId, args);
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
