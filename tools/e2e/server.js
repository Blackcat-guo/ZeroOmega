'use strict';
// 目标站点：记录每个到达的请求，用于判断请求是直连还是经代理转发。
const http = require('http');
const fs = require('fs');

const port = Number(process.argv[2] || 18080);
const logPath = process.argv[3] || 'server.jsonl';

const server = http.createServer((req, res) => {
  const entry = {
    at: Date.now(),
    host: req.headers.host || '',
    url: req.url,
    viaProxy: Boolean(req.headers['x-e2e-via-proxy']),
    via: req.headers['x-e2e-via'] || 'direct'
  };
  fs.appendFileSync(logPath, JSON.stringify(entry) + '\n');
  const body = JSON.stringify({ host: entry.host, url: entry.url, via: entry.via });
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
});

server.listen(port, '127.0.0.1', () => {
  console.log('server listening on 127.0.0.1:' + port + ' log=' + logPath);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
