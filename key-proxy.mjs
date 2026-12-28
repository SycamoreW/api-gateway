import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

// Per-key upstream proxy support.
//
// A channel can define:
//   key_proxies: { "<key fingerprint>": "http://127.0.0.1:24101", ... }
//   proxy_url:   "http://127.0.0.1:24101"   (fallback for keys without a mapping)
//
// Proxy URLs use the HTTP CONNECT method (plain http:// proxies, e.g. mihomo mixed listener).

const agentCache = new Map();

function parseProxyUrl(proxyUrl) {
  let u;
  try {
    u = new URL(String(proxyUrl || '').trim());
  } catch {
    throw new Error(`invalid proxy url: ${proxyUrl}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`unsupported proxy protocol: ${u.protocol}`);
  }
  const auth = u.username || u.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`
    : '';
  return {
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
    secure: u.protocol === 'https:',
    auth,
  };
}

function openProxyTunnel(proxy, targetHost, targetPort, timeoutMs, cb) {
  const socket = proxy.secure
    ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host })
    : net.connect({ host: proxy.host, port: proxy.port });

  let settled = false;
  const finish = (err, sock) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.removeListener('data', onData);
    socket.removeListener('error', onError);
    socket.removeListener('close', onClose);
    if (err) {
      socket.destroy();
      cb(err);
    } else {
      cb(null, sock);
    }
  };
  const timer = setTimeout(() => finish(new Error(`proxy connect timeout: ${proxy.host}:${proxy.port}`)), timeoutMs || 15000);
  const onError = (err) => finish(err);
  const onClose = () => finish(new Error('proxy closed before CONNECT response'));

  let buf = Buffer.alloc(0);
  const onData = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const idx = buf.indexOf('\r\n\r\n');
    if (idx === -1) {
      if (buf.length > 65536) finish(new Error('proxy CONNECT response too large'));
      return;
    }
    const head = buf.subarray(0, idx).toString('latin1');
    const rest = buf.subarray(idx + 4);
    const statusLine = head.split('\r\n')[0] || '';
    const m = statusLine.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/);
    if (!m || m[1] !== '200') {
      finish(new Error(`proxy CONNECT failed: ${statusLine || 'no status'}`));
      return;
    }
    if (rest.length > 0) socket.unshift(rest);
    socket.removeListener('data', onData);
    finish(null, socket);
  };

  socket.on('error', onError);
  socket.on('close', onClose);
  socket.on('data', onData);
  socket.once(proxy.secure ? 'secureConnect' : 'connect', () => {
    const hostHeader = `${targetHost}:${targetPort}`;
    const lines = [
      `CONNECT ${hostHeader} HTTP/1.1`,
      `Host: ${hostHeader}`,
      ...(proxy.auth ? [`Proxy-Authorization: ${proxy.auth}`] : []),
      '',
      '',
    ];
    socket.write(lines.join('\r\n'));
  });
}

function tunnelAgentFor(proxyUrl, targetProtocol) {
  const key = `${proxyUrl}|${targetProtocol}`;
  let agent = agentCache.get(key);
  if (agent) return agent;

  const proxy = parseProxyUrl(proxyUrl);
  const AgentClass = targetProtocol === 'https:' ? https.Agent : http.Agent;
  agent = new AgentClass({ keepAlive: true, maxSockets: 8 });
  agent.createConnection = (options, cb) => {
    const host = options.host || options.hostname;
    const port = Number(options.port) || (targetProtocol === 'https:' ? 443 : 80);
    openProxyTunnel(proxy, host, port, 15000, (err, sock) => {
      if (err) return cb(err);
      if (targetProtocol !== 'https:') return cb(null, sock);
      const tlsSocket = tls.connect({
        socket: sock,
        servername: options.servername || host,
        rejectUnauthorized: options.rejectUnauthorized !== false,
      });
      tlsSocket.once('secureConnect', () => cb(null, tlsSocket));
      tlsSocket.once('error', (tlsErr) => cb(tlsErr));
    });
  };
  agentCache.set(key, agent);
  return agent;
}

// Returns the proxy URL configured for the given upstream key, or '' for a direct connection.
export function resolveKeyProxy(channel = {}, keyFingerprint = '', rawKey = '') {
  const map = channel.key_proxies;
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    if (keyFingerprint && typeof map[keyFingerprint] === 'string' && map[keyFingerprint].trim()) return map[keyFingerprint].trim();
    if (rawKey && typeof map[rawKey] === 'string' && map[rawKey].trim()) return map[rawKey].trim();
  }
  const fallback = typeof channel.proxy_url === 'string' ? channel.proxy_url.trim() : '';
  return fallback;
}

// Mutates request options so the request is tunnelled through proxyUrl. No-op when proxyUrl is empty.
export function applyProxyOptions(options, proxyUrl) {
  const url = String(proxyUrl || '').trim();
  if (!url) return options;
  const protocol = options._targetProtocol || (options.port === 443 ? 'https:' : 'http:');
  options.agent = tunnelAgentFor(url, protocol);
  return options;
}

// Minimal fetch()-like helper that supports HTTP CONNECT proxies. Used by key testing where
// global fetch() cannot be routed through a per-key proxy.
export function requestViaProxy(urlStr, { method = 'GET', headers = {}, body, timeoutMs = 1800000, proxyUrl = '', maxBytes = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        ...headers,
        ...(payload ? { 'content-length': payload.length } : {}),
      },
      _targetProtocol: parsed.protocol,
    };
    applyProxyOptions(options, proxyUrl);
    const req = transport.request(options, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) return res.destroy(new Error('Response too large'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: res.headers,
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('upstream timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
