const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const REACT_API = 'https://homely-worthy-autotote--sadewrashmika06.replit.app';

// Load index.html once
const htmlFile = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

const server = http.createServer((req, res) => {
  // API proxy — forward /api/react to Replit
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

  // Serve the website
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(htmlFile);
});

server.listen(PORT, () => {
  console.log('LASINDU MD REACT running on port ' + PORT);
});
