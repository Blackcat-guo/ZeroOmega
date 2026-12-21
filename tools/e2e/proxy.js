'use strict';
// 最小 HTTP 转发代理：收到绝对 URI 请求后转发到源站，并记录一条日志。
// 支持 CONNECT（HTTPS 隧道），隧道只记录不解析。
const http = require('http');
const net = require('net');
const fs = require('fs');

const port = Number(process.argv[2] || 18081);
const logPath = process.argv[3] || 'proxy.jsonl';

function log(entry) {
  fs.appendFileSync(logPath, JSON.stringify(Object.assign({ at: Date.now() }, entry)) + '\n');
}

const server = http.createServer((req, res) => {
  let target;
  try {
    target = new URL(req.url);
  } catch (error) {
    log({ kind: 'bad-request', url: req.url });
    res.writeHead(400).end('bad request');
    return;
  }
  log({ kind: 'http', method: req.method, url: req.url, host: target.host });

  const headers = Object.assign({}, req.headers);
  headers['x-e2e-via'] = 'proxy';
  headers['x-e2e-via-proxy'] = '1';
  delete headers['proxy-connection'];
  headers.host = target.host;

  const upstream = http.request({
    host: target.hostname,
    port: target.port || 80,
    path: target.pathname + target.search,
    method: req.method,
    headers
  }, (upRes) => {
    res.writeHead(upRes.statusCode, upRes.headers);
    upRes.pipe(res);
  });
  upstream.on('error', (error) => {
    log({ kind: 'http-error', url: req.url, message: error.message });
    res.writeHead(502).end('proxy error: ' + error.message);
  });
  req.pipe(upstream);
});

server.on('connect', (req, clientSocket, head) => {
  log({ kind: 'connect', url: req.url });
  const [host, portText] = req.url.split(':');
  const upstream = net.connect(Number(portText || 443), host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstream.destroy());
});

server.listen(port, '127.0.0.1', () => {
  console.log('proxy listening on 127.0.0.1:' + port + ' log=' + logPath);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
